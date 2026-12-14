import {
  decodeMessage,
  usageInputTokens,
  type AssistantMessage,
  type ChatMessage,
  type CompletionResponse,
  type ModelProvider,
  type ModelProviderRequest,
  type ProviderMessage
} from "@arden-hq/loop"
import { CONTEXT_COMPACTION_STATUS } from "@arden-hq/protocol/context"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Clock, Context, DateTime, Effect, Exit, Layer, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { ServerConfig } from "../config/service.js"
import { meteredModelCall } from "../models/call-usage.js"
import { ModelCatalog } from "../models/catalog.js"
import {
  currentPlanReading,
  QUOTA_DECISION,
  quotaDecision,
  quotaLimits
} from "../models/plan-limits.js"
import { ModelProviderService } from "../models/provider.js"
import { compactionMinimumWarmOutput } from "../models/side-call.js"
import {
  ContextCompactionStore,
  type ContextCompactionSnapshot,
  type ContextCompactionStoreError
} from "../persistence/compaction/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { ChatEventStore, type ChatEventStoreError } from "../persistence/events/store.js"
import { ModelStore, type ModelStoreError } from "../persistence/models/store.js"
import { LimitSettingsStore } from "../persistence/settings/store.js"
import {
  COMPACTION_KIND,
  type StoredMessageEnvelope,
  type TranscriptMessageDraft
} from "../persistence/transcript/model.js"
import { UsageStore } from "../persistence/usage/store.js"
import { currentMillis } from "../runtime/clock.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import { operationalCauseText } from "../runtime/operational-events.js"
import {
  COMPACTION_KEEP_RATIO,
  compactionPromptHeadroom,
  compactionTargetTokens,
  defaultCompactionSummaryTargetTokens,
  estimateHistoryTokens,
  handoffContent,
  messagesTextBytes,
  messageTextBytes,
  planCompaction,
  summarizeContext,
  type CompactionPlan
} from "./planner.js"

export const CONTEXT_COMPACTION_FAILURE = {
  invalid: "invalid",
  notFound: "not_found",
  conflict: "conflict",
  unavailable: "unavailable",
  provider: "provider",
  storage: "storage"
} as const

type CompactionOperation = "manual" | "automatic" | "idle"

export class ContextCompactionError extends Schema.TaggedError<ContextCompactionError>()(
  "ContextCompactionError",
  {
    operation: Schema.Literals(["manual", "automatic", "idle"]),
    reason: Schema.Literals(Object.values(CONTEXT_COMPACTION_FAILURE)),
    message: Schema.String,
    sessionId: Schema.optionalKey(Schema.NonEmptyString),
    runId: Schema.optionalKey(Schema.NonEmptyString),
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const compactionError = (
  operation: CompactionOperation,
  reason: ContextCompactionError["reason"],
  message: string,
  input?: { readonly sessionId?: string; readonly runId?: string; readonly cause?: unknown }
): ContextCompactionError =>
  new ContextCompactionError({
    operation,
    reason,
    message,
    ...(input?.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input?.runId === undefined ? {} : { runId: input.runId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause })
  })

const mapCompactionError = (
  operation: CompactionOperation,
  sessionId: string | undefined,
  runId: string | undefined,
  cause: ContextCompactionStoreError | ModelStoreError | ChatEventStoreError
): ContextCompactionError => {
  let reason: ContextCompactionError["reason"] = "storage"
  if (cause._tag === "ContextCompactionStoreError") {
    reason = cause.reason === STORE_REASON.corrupt ? STORE_REASON.storage : cause.reason
  } else if (cause._tag === "ModelStoreError") {
    reason =
      cause.reason === STORE_REASON.unavailable || cause.reason === STORE_REASON.storage
        ? cause.reason
        : STORE_REASON.invalid
  }
  return compactionError(operation, reason, cause.message, {
    ...(cause._tag === "ContextCompactionStoreError"
      ? {
          ...(cause.sessionId === undefined ? {} : { sessionId: cause.sessionId }),
          ...(cause.runId === undefined ? {} : { runId: cause.runId })
        }
      : {
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(runId === undefined ? {} : { runId })
        }),
    cause
  })
}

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

export interface IdleCompactionRequest extends SummaryRequest {
  readonly response: CompletionResponse
  readonly startedAt: number
}

export interface IdleCompactionCandidate extends IdleCompactionRequest {
  readonly dueAt: number
  readonly inputTokens: number
}

export type IdleCompactionDecision =
  | {
      readonly sessionId: string
      readonly decision: "queued" | "skipped" | "ran"
      readonly reason: string
    }
  | {
      readonly sessionId: string
      readonly decision: "failed"
      readonly reason: string
      readonly cause: string
    }

const MIN_IDLE_INPUT_TOKENS = 64_000
const MAX_IDLE_INPUT_TOKENS = 200_000
const MIN_IDLE_WINDOW_SHARE = 0.4
const POST_REPLY_COMPACTION_SHARE = 0.9
const POST_REPLY_SETTLE_MS = 1_000
const IDLE_LATE_MS = 60_000

const idleMinInputTokens = (hardLimit: number | undefined): number =>
  hardLimit === undefined
    ? MIN_IDLE_INPUT_TOKENS
    : Math.min(MAX_IDLE_INPUT_TOKENS, Math.floor(hardLimit * MIN_IDLE_WINDOW_SHARE))

const proactiveMinInputTokens = (compactionTrigger: number | undefined): number | undefined =>
  compactionTrigger === undefined
    ? undefined
    : Math.floor(compactionTrigger * POST_REPLY_COMPACTION_SHARE)

const replayedAssistant = ({
  content,
  tool_calls,
  reasoning_content,
  provider_tool_calls,
  output_parts,
  ...carried
}: ProviderMessage): AssistantMessage => ({
  ...carried,
  role: ROLE.assistant,
  content: content ?? "",
  tool_calls: tool_calls ?? [],
  output_parts: output_parts ?? [],
  ...(reasoning_content === null ? {} : { reasoning_content }),
  ...(provider_tool_calls === null || provider_tool_calls === undefined
    ? {}
    : { provider_tool_calls })
})

const replayPrefix = (
  saved: SummaryRequest | undefined,
  input: PrefixInput
): ModelProviderRequest | undefined => {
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
  return saved.request
}

class SummaryRequests {
  private readonly requests = new Map<string, SummaryRequest>()

  remember({ sessionId, provider, request, response }: IdleCompactionRequest): SummaryRequest {
    const { signal: _signal, steering: _steering, ...replay } = request
    const inputTokens = usageInputTokens(response.usage)
    this.requests.delete(sessionId)
    const saved: SummaryRequest = {
      sessionId,
      provider,
      request: { ...replay, messages: [...request.messages] },
      ...(inputTokens > 0 ? { inputTokens } : {})
    }
    this.requests.set(sessionId, saved)
    if (this.requests.size > 8) {
      const oldest = this.requests.keys().next()
      if (!oldest.done) this.requests.delete(oldest.value)
    }
    return saved
  }

  prefix(input: PrefixInput): PrefixMatch | undefined {
    const saved = this.requests.get(input.sessionId)
    const request = replayPrefix(saved, input)
    if (request === undefined) return undefined
    return {
      request,
      ...(saved?.inputTokens === undefined ? {} : { inputTokens: saved.inputTokens })
    }
  }

  forget(sessionId: string): void {
    this.requests.delete(sessionId)
  }
}

export class IdleCompactionQueue {
  private readonly pending = new Map<string, IdleCompactionCandidate>()
  private readonly wakeListeners = new Set<() => void>()
  private active: { readonly sessionId: string; readonly controller: AbortController } | undefined

  constructor(
    private readonly options: {
      readonly delayMs: number
      readonly postReplyDelayMs?: number
      readonly isModelEligible?: (modelId: string) => boolean
      readonly minInputTokens?: (modelId: string) => number | undefined
      readonly proactiveMinInputTokens?: (modelId: string) => number | undefined
      readonly report?: (decision: IdleCompactionDecision) => void
    }
  ) {}

  private notifyWake(): void {
    const listeners = [...this.wakeListeners]
    this.wakeListeners.clear()
    for (const listener of listeners) listener()
  }

  onWake(listener: () => void): () => void {
    this.wakeListeners.add(listener)
    return () => {
      this.wakeListeners.delete(listener)
    }
  }

  nextDueAt(): number | undefined {
    let earliest: number | undefined
    for (const candidate of this.pending.values()) {
      if (earliest === undefined || candidate.dueAt < earliest) earliest = candidate.dueAt
    }
    return earliest
  }

  promoteAfterReply(sessionId: string): boolean {
    const candidate = this.pending.get(sessionId)
    if (candidate === undefined) return false
    const proactiveMin = this.options.proactiveMinInputTokens?.(candidate.request.model)
    if (proactiveMin === undefined) return false
    const projectedNextInput =
      candidate.inputTokens + (candidate.response.usage.completion_tokens ?? 0)
    if (projectedNextInput < proactiveMin) return false
    const settleMs = this.options.postReplyDelayMs ?? POST_REPLY_SETTLE_MS
    const promotedDueAt = currentMillis() + settleMs
    if (promotedDueAt >= candidate.dueAt) return false
    this.pending.set(sessionId, { ...candidate, dueAt: promotedDueAt })
    this.decide(sessionId, "queued", "promoted after reply near compaction threshold")
    this.notifyWake()
    return true
  }

  private rejection(
    input: IdleCompactionRequest,
    inputTokens: number,
    minTokens: number
  ): string | undefined {
    if (input.response.finish_reason !== "stop") return "request did not end on stop"
    if (
      (input.response.message.tool_calls?.length ?? 0) > 0 ||
      (input.response.message.provider_tool_calls?.length ?? 0) > 0
    )
      return "request ended on tool calls"
    if (input.response.continuation === true) return "request is a continuation"
    if (!(this.options.isModelEligible?.(input.request.model) ?? true))
      return "model is not idle-capable"
    if (input.request.responseFormat !== undefined) return "structured output request"
    if (input.request.cacheScope === undefined) return "request has no cache scope"
    if (
      (input.response.usage.cache_read_tokens ?? 0) === 0 &&
      (input.response.usage.cache_write_tokens ?? 0) === 0
    )
      return "no cache read"
    if (inputTokens < minTokens) return "below idle compaction threshold"
    return undefined
  }

  private decide(sessionId: string, decision: "queued" | "skipped", reason: string): void {
    this.options.report?.({ sessionId, decision, reason })
  }

  remember(input: IdleCompactionRequest): void {
    this.cancel(input.sessionId, "chat ran again")
    if (this.options.delayMs <= 0) return
    const inputTokens = usageInputTokens(input.response.usage)
    const minTokens = this.options.minInputTokens?.(input.request.model) ?? MIN_IDLE_INPUT_TOKENS
    const rejection = this.rejection(input, inputTokens, minTokens)
    if (rejection !== undefined) {
      if (inputTokens >= MIN_IDLE_INPUT_TOKENS) this.decide(input.sessionId, "skipped", rejection)
      return
    }
    this.pending.set(input.sessionId, {
      ...input,
      inputTokens,
      dueAt: currentMillis() + this.options.delayMs
    })
    this.decide(
      input.sessionId,
      "queued",
      `due in ${Math.round(this.options.delayMs / 1000)} seconds`
    )
    if (this.pending.size > 8) {
      const oldest = this.pending.keys().next().value
      if (oldest !== undefined) {
        this.pending.delete(oldest)
        this.decide(oldest, "skipped", "queue full, oldest dropped")
      }
    }
  }

  take(now: number): IdleCompactionCandidate | undefined {
    for (const [id, candidate] of this.pending) {
      if (now < candidate.startedAt) {
        this.pending.delete(id)
        this.decide(id, "skipped", "clock moved back")
      }
      if (now < candidate.dueAt) continue
      this.pending.delete(id)
      if (now - candidate.dueAt <= IDLE_LATE_MS) return candidate
      this.decide(id, "skipped", "missed its time by over a minute")
    }
    return undefined
  }

  cancel(sessionId: string, reason: string): void {
    if (this.pending.delete(sessionId)) this.decide(sessionId, "skipped", reason)
    this.interrupt(sessionId)
  }

  interrupt(sessionId: string): void {
    if (this.active?.sessionId === sessionId) this.active.controller.abort()
  }

  start(candidate: IdleCompactionCandidate): AbortController {
    if (this.active !== undefined) throw new Error("Idle compaction is already running")
    const controller = new AbortController()
    this.active = { sessionId: candidate.sessionId, controller }
    return controller
  }

  finish(controller: AbortController): void {
    if (this.active?.controller === controller) this.active = undefined
  }

  clear(reason: string): void {
    for (const id of this.pending.keys()) this.decide(id, "skipped", reason)
    this.pending.clear()
    this.active?.controller.abort()
  }
}

export const makeIdleCompactor = Effect.fn("ContextCompaction.makeIdleCompactor")(
  function* (input: {
    readonly report: (decision: IdleCompactionDecision) => void
    readonly commit: (
      snapshot: ContextCompactionSnapshot,
      plan: CompactionPlan,
      summary: string
    ) => Effect.Effect<unknown, unknown>
  }) {
    const provider = yield* ModelProviderService
    const models = yield* ModelStore
    const catalog = yield* ModelCatalog
    const store = yield* ContextCompactionStore
    const limits = yield* LimitSettingsStore
    const usage = yield* UsageStore
    const compact = Effect.fn("ContextCompaction.idle")(function* (
      candidate: IdleCompactionCandidate,
      signal: AbortSignal
    ) {
      const skip = (reason: string) =>
        input.report({ sessionId: candidate.sessionId, decision: "skipped", reason })
      const route = provider.current()
      if (route?.provider !== candidate.provider) return skip("model route changed")
      const now = yield* Clock.currentTimeMillis
      if (now < candidate.dueAt || now - candidate.dueAt > IDLE_LATE_MS)
        return skip("not at its time")
      const snapshot = yield* store.snapshot({ sessionId: candidate.sessionId, purpose: "idle" })
      const selection = yield* models.selection(candidate.sessionId)
      if (selection.modelId === null) return skip("chat has no model")
      const modelId = selection.modelId
      const planLimits = route.planLimits
      if (planLimits !== undefined && route.planMeters(modelId)) {
        const reading = yield* Effect.promise(() => currentPlanReading(planLimits, now))
        const checkedAt = yield* Clock.currentTimeMillis
        if (reading === undefined) return skip("no plan reading")
        if (checkedAt < reading.observedAt || checkedAt - reading.observedAt > IDLE_LATE_MS)
          return skip("plan reading older than a minute")
        if (!reading.windows.some((window) => window.resetsAt > checkedAt))
          return skip("plan reading has no open window")
        const quota = quotaDecision({
          reading,
          limits: quotaLimits(yield* limits.settings()),
          quotaClass: "background",
          itemLimitPercent: undefined,
          now: checkedAt
        })
        if (quota.kind !== QUOTA_DECISION.admit) return skip(`quota paused: ${quota.reason}`)
      }
      const plan = planCompaction(snapshot.messages, snapshot.ownerWords, COMPACTION_KEEP_RATIO)
      if (plan === null) return skip("nothing to compact")
      if (plan.sourceText.length === 0) return skip("no new conversation to compact")
      const cachedRequest = replayPrefix(candidate, {
        sessionId: candidate.sessionId,
        provider: route.provider,
        model: modelId,
        reasoningEffort: selection.reasoningEffort,
        source: plan.source,
        history: snapshot.messages
      })
      if (cachedRequest === undefined) return skip("request no longer a prefix of the chat")
      const replayCount = cachedRequest.messages.filter(
        (message) =>
          message.role !== ROLE.system ||
          snapshot.messages.some((stored) => stored.message_id === message.message_id)
      ).length
      const expectedToolResults = candidate.response.message.tool_calls?.length ?? 0
      const terminalAssistant = snapshot.messages[replayCount]
      const trailingTools = snapshot.messages.slice(replayCount + 1)
      if (
        snapshot.messages.length !== replayCount + 1 + expectedToolResults ||
        terminalAssistant?.role !== ROLE.assistant ||
        terminalAssistant.content !== candidate.response.message.content ||
        trailingTools.some((message) => message.role !== ROLE.tool)
      )
        return skip("chat changed after the request")
      const replayedTools: Array<ChatMessage> = []
      for (const toolMessage of trailingTools) {
        try {
          replayedTools.push(decodeMessage({ ...toolMessage }))
        } catch {
          return skip("trailing tool result cannot be replayed")
        }
      }
      const budget = yield* models.contextBudget({
        modelId,
        inputTokens: candidate.inputTokens,
        messageCount: snapshot.messages.length
      })
      if (candidate.inputTokens < idleMinInputTokens(budget.hard_limit))
        return skip("below idle compaction threshold")
      const modelDefinition = catalog.installed().models.get(modelId)
      const outputCap = modelDefinition?.context.outputCap
      const summaryTargetTokens = defaultCompactionSummaryTargetTokens(budget.hard_limit)
      const targetTokens = compactionTargetTokens(summaryTargetTokens, budget.hard_limit, outputCap)
      const minWarmOutput = compactionMinimumWarmOutput({
        targetTokens,
        contextWindow: budget.hard_limit,
        effort: selection.reasoningEffort ?? undefined,
        outputCap
      })
      const replayInputTokens = candidate.inputTokens + candidate.response.usage.completion_tokens
      if (
        replayInputTokens + minWarmOutput + compactionPromptHeadroom(budget.hard_limit) >=
        budget.hard_limit
      )
        return skip("summary would not fit the context window")
      const before = messagesTextBytes(snapshot.messages)
      const tailBytes = messagesTextBytes(plan.tail)
      const retained = tailBytes + Buffer.byteLength(handoffContent({ ...snapshot, summary: "" }))
      if (retained >= before / 2) return skip("kept tail too large to save half")
      if (signal.aborted) return skip("aborted before the summary")
      const submittedAt = yield* Clock.currentTimeMillis
      if (
        provider.current() !== route ||
        submittedAt < candidate.dueAt ||
        submittedAt - candidate.dueAt > IDLE_LATE_MS
      )
        return skip("route or time changed before the summary")
      const summary = yield* meteredModelCall(
        usage,
        {
          kind: "compaction",
          owner: { type: "session", sessionId: candidate.sessionId },
          modelId
        },
        (onResponse) =>
          Effect.callback<string, unknown>((resume, fiberSignal) => {
            const pending = summarizeContext({
              provider: route.provider,
              model: modelId,
              reasoningEffort: selection.reasoningEffort,
              declaredEfforts: modelDefinition?.reasoningEfforts,
              sessionRef: snapshot.sessionRef,
              sourceSessionRef: snapshot.sourceSessionRef,
              sourceText: plan.sourceText,
              contextWindow: budget.hard_limit,
              summaryTargetTokens,
              outputCap,
              replacedBytes: messagesTextBytes(plan.source),
              rewriteOversized: false,
              cachedRequest: {
                ...cachedRequest,
                messages: [
                  ...cachedRequest.messages,
                  replayedAssistant(candidate.response.message),
                  ...replayedTools
                ]
              },
              cachedInputTokens: replayInputTokens,
              fallback: "none",
              signal: AbortSignal.any([signal, fiberSignal]),
              onResponse
            })
            pending.then(
              (value) => resume(Effect.succeed(value)),
              (cause: unknown) => resume(Effect.fail(cause))
            )
            return Effect.promise(() =>
              pending.then(
                () => undefined,
                () => undefined
              )
            )
          })
      )
      if (signal.aborted) return skip("aborted during the summary")
      if (provider.current() !== route) return skip("model route changed during the summary")
      if (retained + Buffer.byteLength(summary) > before / 2)
        return skip("summary saved less than half")
      yield* input.commit(snapshot, plan, summary)
      input.report({
        sessionId: candidate.sessionId,
        decision: "ran",
        reason: `${before} bytes to ${retained + Buffer.byteLength(summary)}`
      })
    })
    return (candidate: IdleCompactionCandidate, signal: AbortSignal) =>
      compact(candidate, signal).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? Effect.sync(() =>
                input.report({
                  sessionId: candidate.sessionId,
                  decision: "failed",
                  reason: signal.aborted ? "stopped by activity" : "error or timeout",
                  cause: operationalCauseText(exit.cause)
                })
              )
            : Effect.void
        )
      )
  }
)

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

export interface AutomaticCompactionInput {
  readonly sessionId: string
  readonly runId: string
  readonly inputTokens: number | null
  readonly overflow: boolean
  readonly pendingCallIds?: ReadonlySet<string>
  readonly signal: AbortSignal
}

const storedInputTokens = (snapshot: {
  readonly metadata: ContextCompactionSnapshot["metadata"]
}): number | null => {
  const value = snapshot.metadata.last_input_tokens
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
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
    messagesBefore: snapshot.messages.length,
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
    readonly rememberRequest: (input: IdleCompactionRequest) => void
    readonly idle: {
      readonly queue: IdleCompactionQueue
      readonly compact: (
        candidate: IdleCompactionCandidate,
        signal: AbortSignal
      ) => Effect.Effect<void, unknown>
    }
    readonly manual: (
      sessionId: string
    ) => Effect.Effect<ManualCompactionResult, ContextCompactionError>
    readonly automatic: (
      input: AutomaticCompactionInput
    ) => Effect.Effect<ReadonlyArray<StoredMessageEnvelope> | null, ContextCompactionError>
  }
>()("@arden-hq/server/context/ContextCompaction") {
  static readonly layer = Layer.effect(
    ContextCompaction,
    Effect.gen(function* () {
      const requests = new SummaryRequests()
      const config = yield* ServerConfig
      const diagnostics = yield* Diagnostics
      const context = yield* Effect.context<never>()
      const report = (decision: IdleCompactionDecision) =>
        void Effect.runForkWith(context)(
          diagnostics.operational({
            code: "context.idle_compaction",
            severity: "info",
            ...decision
          })
        )
      const modelProvider = yield* ModelProviderService
      const store = yield* ContextCompactionStore
      const models = yield* ModelStore
      const catalog = yield* ModelCatalog
      const idleQueue = new IdleCompactionQueue({
        delayMs: config.idleCompactionAfterMs,
        isModelEligible: (modelId) =>
          modelProvider.current() !== undefined && catalog.installed().models.has(modelId),
        minInputTokens: (modelId) =>
          idleMinInputTokens(catalog.installed().models.get(modelId)?.context.hardLimit),
        proactiveMinInputTokens: (modelId) =>
          proactiveMinInputTokens(
            catalog.installed().models.get(modelId)?.context.compactionTrigger
          ),
        report
      })
      const events = yield* ChatEventStore
      const usage = yield* UsageStore

      const summarize = Effect.fn("ContextCompaction.summarize")(function* (
        operation: CompactionOperation,
        snapshot: ContextCompactionSnapshot,
        plan: CompactionPlan,
        signal?: AbortSignal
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
              try: () =>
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
                  ...(signal === undefined ? {} : { signal }),
                  onResponse,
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
            ...(operation === "idle" ? { purpose: "idle" as const } : {}),
            expectedContextGeneration: snapshot.contextGeneration,
            expectedContextVersion: snapshot.contextVersion,
            handoff
          })
          .pipe(
            Effect.mapError((cause) => mapCompactionError(operation, undefined, undefined, cause))
          )
        requests.forget(snapshot.sessionId)
        idleQueue.cancel(snapshot.sessionId, "context was compacted")
        return committed
      })

      const manual = Effect.fn("ContextCompaction.manual")(function* (sessionId: string) {
        idleQueue.cancel(sessionId, "compacted by hand")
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

      const automatic = Effect.fn("ContextCompaction.automatic")(function* (
        input: AutomaticCompactionInput
      ) {
        idleQueue.cancel(input.sessionId, "run is compacting itself")
        const measured = yield* store
          .measure({ sessionId: input.sessionId, runId: input.runId })
          .pipe(
            Effect.mapError((cause) => mapCompactionError("automatic", undefined, undefined, cause))
          )
        const reported = input.inputTokens ?? storedInputTokens(measured)
        const loaded =
          reported === null
            ? yield* store
                .snapshot({ sessionId: input.sessionId, runId: input.runId })
                .pipe(
                  Effect.mapError((cause) =>
                    mapCompactionError("automatic", undefined, undefined, cause)
                  )
                )
            : null
        const inputTokens =
          reported ?? (loaded === null ? 0 : estimateHistoryTokens(loaded.messages))
        const budget = yield* models
          .contextBudget({
            modelId: measured.modelId,
            inputTokens,
            messageCount: measured.messageCount
          })
          .pipe(
            Effect.mapError((cause) =>
              mapCompactionError("automatic", input.sessionId, undefined, cause)
            )
          )
        if (!input.overflow && inputTokens < budget.compaction_trigger) return null
        const snapshot =
          loaded ??
          (yield* store
            .snapshot({ sessionId: input.sessionId, runId: input.runId })
            .pipe(
              Effect.mapError((cause) =>
                mapCompactionError("automatic", undefined, undefined, cause)
              )
            ))
        const plan = planCompaction(
          snapshot.messages,
          snapshot.ownerWords,
          COMPACTION_KEEP_RATIO,
          input.pendingCallIds
        )
        if (plan === null) return null
        const compactionId = randomUUID()
        const messagesBefore = snapshot.messages.length
        yield* events
          .append({
            sessionId: input.sessionId,
            events: [
              {
                event: {
                  type: "compaction_started",
                  run_id: input.runId,
                  compaction_id: compactionId,
                  messages_before: messagesBefore
                },
                runId: input.runId
              }
            ]
          })
          .pipe(
            Effect.mapError((cause) =>
              mapCompactionError("automatic", input.sessionId, input.runId, cause)
            )
          )

        const compact = Effect.gen(function* () {
          const summary = yield* summarize("automatic", snapshot, plan, input.signal)
          return yield* commit("automatic", snapshot, plan, summary, compactionId)
        })
        const committed = yield* compact.pipe(
          Effect.onExit((exit) => {
            const succeeded = Exit.isSuccess(exit)
            let outcome: "succeeded" | "failed" | "cancelled"
            if (succeeded) outcome = "succeeded"
            else if (input.signal.aborted) outcome = "cancelled"
            else outcome = "failed"
            return events
              .append({
                sessionId: input.sessionId,
                events: [
                  {
                    event: {
                      type: "compaction_finished",
                      run_id: input.runId,
                      compaction_id: compactionId,
                      outcome,
                      messages_before: messagesBefore,
                      messages_after: succeeded ? exit.value.messagesAfter : messagesBefore
                    },
                    runId: input.runId,
                    admission: "detached" as const
                  }
                ]
              })
              .pipe(
                Effect.mapError((cause) =>
                  mapCompactionError("automatic", input.sessionId, input.runId, cause)
                ),
                Effect.asVoid
              )
          })
        )
        return committed.messages
      })

      const compactIdle = yield* makeIdleCompactor({
        report,
        commit: (snapshot, plan, summary) => commit("idle", snapshot, plan, summary)
      })
      return ContextCompaction.of({
        idle: { queue: idleQueue, compact: compactIdle },
        manual,
        automatic,
        rememberRequest: (input) => {
          const saved = requests.remember(input)
          idleQueue.remember({ ...input, ...saved })
        }
      })
    })
  )
}
