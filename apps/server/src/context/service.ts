import {
  usageInputTokens,
  type CompletionResponse,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { CONTEXT_COMPACTION_STATUS } from "@arden-hq/protocol/context"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Context, DateTime, Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { meteredModelCall } from "../models/call-usage.js"
import { ModelCatalog } from "../models/catalog.js"
import { ModelProviderService } from "../models/provider.js"
import {
  ContextCompactionStore,
  type ContextCompactionSnapshot
} from "../persistence/compaction/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { ChatEventStore } from "../persistence/events/store.js"
import { ModelStore } from "../persistence/models/store.js"
import {
  COMPACTION_KIND,
  type StoredMessageEnvelope,
  type TranscriptMessageDraft
} from "../persistence/transcript/model.js"
import { UsageStore } from "../persistence/usage/store.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import { InFlightCompactions } from "./inflight-compaction.js"
import {
  makeAutomaticCompaction,
  type AutomaticCompactionInput,
  type AutomaticCompactionResult
} from "./automatic-compaction.js"
import {
  compactionError,
  mapCompactionError,
  type CompactionOperation,
  type ContextCompactionError
} from "./compaction-error.js"
import {
  COMPACTION_KEEP_RATIO,
  defaultCompactionSummaryTargetTokens,
  handoffContent,
  messagesTextBytes,
  messageTextBytes,
  planCompaction,
  summarizeContext,
  type CompactionPlan
} from "./planner.js"

interface SummaryRequest {
  readonly sessionId: string
  readonly provider: ModelProvider
  readonly request: ModelProviderRequest
  readonly inputTokens?: number | undefined
}

interface PrefixMatch {
  readonly request: ModelProviderRequest
  readonly inputTokens?: number | undefined
}

interface PrefixInput {
  readonly sessionId: string
  readonly provider: ModelProvider
  readonly model: string
  readonly reasoningEffort: string | null
  readonly source: ReadonlyArray<StoredMessageEnvelope>
  readonly history: ReadonlyArray<StoredMessageEnvelope>
}

export interface CompletedRequest extends SummaryRequest {
  readonly response: CompletionResponse
}

const MAX_SUMMARY_REQUESTS = 8

class SummaryRequests {
  private readonly requests = new Map<string, SummaryRequest>()

  remember({ sessionId, provider, request, response }: CompletedRequest): void {
    const { signal: _signal, steering: _steering, ...replay } = request
    const inputTokens = usageInputTokens(response.usage)
    this.requests.delete(sessionId)
    this.requests.set(sessionId, {
      sessionId,
      provider,
      request: { ...replay, messages: [...request.messages] },
      ...(inputTokens > 0 ? { inputTokens } : {})
    })
    if (this.requests.size > MAX_SUMMARY_REQUESTS) {
      const oldest = this.requests.keys().next()
      if (!oldest.done) this.requests.delete(oldest.value)
    }
  }

  prefix(input: PrefixInput): PrefixMatch | undefined {
    const saved = this.requests.get(input.sessionId)
    if (
      saved === undefined ||
      saved.provider !== input.provider ||
      saved.request.model !== input.model ||
      (saved.request.reasoningEffort ?? null) !== input.reasoningEffort ||
      saved.request.responseFormat !== undefined
    )
      return undefined
    const historyIds = new Set(input.history.map((message) => message.message_id))
    const replay = saved.request.messages.filter(
      (message) =>
        message.role !== ROLE.system ||
        (message.message_id !== undefined && historyIds.has(message.message_id))
    )
    if (
      input.source.length === 0 ||
      replay.length < input.source.length ||
      replay.length > input.history.length ||
      replay.some((message, index) => message.message_id !== input.history[index]?.message_id) ||
      input.source.some((message, index) => message.message_id !== replay[index]?.message_id)
    )
      return undefined
    return {
      request: saved.request,
      ...(saved.inputTokens === undefined ? {} : { inputTokens: saved.inputTokens })
    }
  }

  cacheOptions({
    sessionId,
    provider,
    model
  }: Pick<PrefixInput, "sessionId" | "provider" | "model">): Pick<
    ModelProviderRequest,
    "cacheTtl" | "cacheScope"
  > {
    const saved = this.requests.get(sessionId)
    if (saved?.provider !== provider || saved.request.model !== model) return {}
    const { cacheTtl, cacheScope } = saved.request
    return {
      ...(cacheTtl === undefined ? {} : { cacheTtl }),
      ...(cacheScope === undefined ? {} : { cacheScope })
    }
  }

  forget(sessionId: string): void {
    this.requests.delete(sessionId)
  }
}

export type ManualCompactionResult =
  | { readonly status: typeof CONTEXT_COMPACTION_STATUS.noSession; readonly message: string }
  | {
      readonly status: typeof CONTEXT_COMPACTION_STATUS.nothingToCompact
      readonly message: string
      readonly messageCount: number
    }
  | {
      readonly status: typeof CONTEXT_COMPACTION_STATUS.compacted
      readonly message: string
      readonly beforeMessages: number
      readonly afterMessages: number
      readonly messagesCompressed: number
    }

const makeHandoff = Effect.fn("ContextCompaction.makeHandoff")(function* (
  snapshot: ContextCompactionSnapshot,
  plan: CompactionPlan,
  summary: string,
  reason: CompactionOperation,
  compactionId = randomUUID()
): Effect.fn.Return<TranscriptMessageDraft> {
  const createdAt = yield* DateTime.now
  const preservedTailIds = plan.tail.map((message) => message.message_id)
  const receipt = {
    compactionId,
    kind: COMPACTION_KIND.sessionHandoff,
    messageStartId: plan.messageStartId,
    messageEndId: plan.messageEndId,
    ...(plan.parentCompactionId === undefined
      ? {}
      : { parentCompactionId: plan.parentCompactionId }),
    reason,
    messagesBefore: snapshot.activeMessageIds.length,
    messagesAfter: 1 + preservedTailIds.length,
    preservedTailIds
  }
  const envelope: StoredMessageEnvelope = {
    message_id: compactionId,
    role: ROLE.handoff,
    created_at: DateTime.formatIso(createdAt),
    content: handoffContent({ ...snapshot, summary }),
    compaction: {
      compaction_id: compactionId,
      kind: receipt.kind,
      message_start_id: receipt.messageStartId,
      message_end_id: receipt.messageEndId,
      ...(receipt.parentCompactionId === undefined
        ? {}
        : { parent_compaction_id: receipt.parentCompactionId }),
      reason,
      messages_before: receipt.messagesBefore,
      messages_after: receipt.messagesAfter,
      preserved_tail_ids: [...preservedTailIds]
    }
  }
  return {
    messageId: compactionId,
    role: ROLE.handoff,
    envelope,
    clientId: null,
    createdAt,
    searchText: null,
    compaction: receipt
  }
})

export class ContextCompaction extends Context.Service<
  ContextCompaction,
  {
    readonly rememberRequest: (input: CompletedRequest) => void
    readonly manual: (
      sessionId: string
    ) => Effect.Effect<ManualCompactionResult, ContextCompactionError>
    readonly automatic: (
      input: AutomaticCompactionInput
    ) => Effect.Effect<AutomaticCompactionResult, ContextCompactionError>
  }
>()("@arden-hq/server/context/ContextCompaction") {
  static readonly layer = Layer.effect(
    ContextCompaction,
    Effect.gen(function* () {
      const requests = new SummaryRequests()
      const inflight = new InFlightCompactions()
      yield* Effect.addFinalizer(() => Effect.sync(() => inflight.close()))
      const diagnostics = yield* Diagnostics
      const modelProvider = yield* ModelProviderService
      const store = yield* ContextCompactionStore
      const models = yield* ModelStore
      const catalog = yield* ModelCatalog
      const events = yield* ChatEventStore
      const usage = yield* UsageStore

      const summarize = Effect.fn("ContextCompaction.summarize")(function* (
        operation: CompactionOperation,
        snapshot: ContextCompactionSnapshot,
        plan: CompactionPlan,
        signal?: AbortSignal,
        cacheOptions?: AutomaticCompactionInput["cacheOptions"]
      ) {
        const route = modelProvider.current()
        if (route === undefined) {
          return yield* compactionError(
            operation,
            "unavailable",
            "Context compaction provider is not configured",
            {
              sessionId: snapshot.sessionId,
              ...(snapshot.runId === null ? {} : { runId: snapshot.runId })
            }
          )
        }
        const selection =
          snapshot.runAssignment !== null
            ? snapshot.runAssignment
            : yield* models
                .selection(snapshot.sessionId)
                .pipe(
                  Effect.mapError((cause) =>
                    mapCompactionError(operation, snapshot.sessionId, undefined, cause)
                  )
                )
        const modelId = selection.modelId
        if (modelId === null) {
          return yield* compactionError(operation, "unavailable", "No Chat model is configured", {
            sessionId: snapshot.sessionId
          })
        }
        const budget = yield* models
          .contextBudget({
            modelId,
            inputTokens: 0,
            messageCount: snapshot.messages.length
          })
          .pipe(
            Effect.mapError((cause) =>
              mapCompactionError(operation, snapshot.sessionId, undefined, cause)
            )
          )
        const modelDefinition = catalog.installed().models.get(modelId)
        const cached = requests.prefix({
          sessionId: snapshot.sessionId,
          provider: route.provider,
          model: modelId,
          reasoningEffort: selection.reasoningEffort,
          source: plan.source,
          history: snapshot.messages
        })
        return yield* meteredModelCall(
          usage,
          {
            kind: "compaction",
            owner: { type: "session", sessionId: snapshot.sessionId },
            modelId
          },
          (onResponse) =>
            Effect.tryPromise({
              try: (fiberSignal) =>
                summarizeContext({
                  provider: route.provider,
                  model: modelId,
                  reasoningEffort: selection.reasoningEffort,
                  declaredEfforts: modelDefinition?.reasoningEfforts,
                  sessionRef: snapshot.sessionRef,
                  sourceSessionRef: snapshot.sourceSessionRef,
                  sourceText: plan.sourceText,
                  ...(plan.priorSummary === undefined ? {} : { priorSummary: plan.priorSummary }),
                  contextWindow: budget.hard_limit,
                  summaryTargetTokens: defaultCompactionSummaryTargetTokens(budget.hard_limit),
                  outputCap: modelDefinition?.context.outputCap,
                  replacedBytes: messagesTextBytes(plan.source),
                  signal:
                    signal === undefined ? fiberSignal : AbortSignal.any([signal, fiberSignal]),
                  onResponse,
                  cacheOptions: {
                    ...requests.cacheOptions({
                      sessionId: snapshot.sessionId,
                      provider: route.provider,
                      model: modelId
                    }),
                    ...cacheOptions
                  },
                  cachedRequest: cached?.request,
                  cachedInputTokens: cached?.inputTokens
                }),
              catch: (cause) =>
                compactionError(operation, "provider", "Could not summarize the active context", {
                  sessionId: snapshot.sessionId,
                  ...(snapshot.runId === null ? {} : { runId: snapshot.runId }),
                  cause
                })
            })
        )
      })

      const commit = Effect.fn("ContextCompaction.commit")(function* (
        operation: CompactionOperation,
        snapshot: ContextCompactionSnapshot,
        plan: CompactionPlan,
        summary: string,
        compactionId?: string
      ) {
        const handoff = yield* makeHandoff(snapshot, plan, summary, operation, compactionId)
        if (messageTextBytes(handoff.envelope) >= messagesTextBytes(plan.source))
          return yield* compactionError(
            operation,
            "invalid",
            "Compaction did not shrink the replaced history",
            { sessionId: snapshot.sessionId }
          )
        const committed = yield* store
          .commit({
            sessionId: snapshot.sessionId,
            ...(snapshot.runId === null ? {} : { runId: snapshot.runId }),
            expectedContextGeneration: snapshot.contextGeneration,
            expectedContextVersion: snapshot.contextVersion,
            handoff
          })
          .pipe(
            Effect.mapError((cause) => mapCompactionError(operation, undefined, undefined, cause))
          )
        requests.forget(snapshot.sessionId)
        inflight.discard(snapshot.sessionId)
        return committed
      })

      const manual = Effect.fn("ContextCompaction.manual")(function* (sessionId: string) {
        const snapshot = yield* store.snapshot({ sessionId }).pipe(
          Effect.mapError((cause) => mapCompactionError("manual", undefined, undefined, cause)),
          Effect.catchTag("ContextCompactionError", (cause) =>
            cause.reason === STORE_REASON.not_found ? Effect.succeed(null) : Effect.fail(cause)
          )
        )
        if (snapshot === null) {
          return { status: "no_session", message: "Nothing to compact in this chat yet." } as const
        }
        const plan = planCompaction(snapshot.messages, snapshot.ownerWords, COMPACTION_KEEP_RATIO)
        if (plan === null) {
          return {
            status: "nothing_to_compact",
            message: `Nothing to compact (${snapshot.messages.length} messages)`,
            messageCount: snapshot.messages.length
          } as const
        }
        const summary = yield* summarize("manual", snapshot, plan)
        const committed = yield* commit("manual", snapshot, plan, summary)
        return {
          status: "compacted",
          message: `Compacted ${committed.messagesBefore} → ${committed.messagesAfter} messages`,
          beforeMessages: committed.messagesBefore,
          afterMessages: committed.messagesAfter,
          messagesCompressed: plan.source.length
        } as const
      })

      const automatic = makeAutomaticCompaction({
        store,
        models,
        events,
        diagnostics,
        inflight,
        summarize: (snapshot, plan, signal, cacheOptions) =>
          summarize("automatic", snapshot, plan, signal, cacheOptions),
        commit: (snapshot, plan, summary, id) => commit("automatic", snapshot, plan, summary, id)
      })

      return ContextCompaction.of({
        manual,
        automatic,
        rememberRequest: (input) => requests.remember(input)
      })
    })
  )
}
