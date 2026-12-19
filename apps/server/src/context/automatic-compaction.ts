import type { ModelProviderRequest } from "@arden-hq/loop"
import { randomUUID } from "node:crypto"
import { Clock, Effect, Exit } from "effect"
import type {
  ContextCompactionCommitResult,
  ContextCompactionSnapshot,
  ContextCompactionStore
} from "../persistence/compaction/store.js"
import type { ChatEventStore } from "../persistence/events/store.js"
import { effectiveCompactionTrigger } from "../models/host.js"
import type { ModelStore } from "../persistence/models/store.js"
import type { StoredMessageEnvelope } from "../persistence/transcript/model.js"
import type { DiagnosticsService } from "../runtime/diagnostics.js"
import {
  CONTEXT_COMPACTION_FAILURE,
  mapCompactionError,
  type ContextCompactionError
} from "./compaction-error.js"
import {
  COMPACTION_MODE,
  rebaseInFlight,
  softCompactionTrigger,
  type CompactionMode,
  type InFlightCompactions,
  type InFlightJob
} from "./inflight-compaction.js"
import {
  COMPACTION_KEEP_RATIO,
  estimateHistoryTokens,
  planCompaction,
  type CompactionPlan
} from "./planner.js"

export type AutomaticCompactionResult =
  | { readonly mode: typeof COMPACTION_MODE.none; readonly blockingMs: number }
  | {
      readonly mode: typeof COMPACTION_MODE.asyncInflight | typeof COMPACTION_MODE.syncBlocking
      readonly blockingMs: number
      readonly messages: ReadonlyArray<StoredMessageEnvelope>
    }

export interface AutomaticCompactionInput {
  readonly sessionId: string
  readonly runId: string
  readonly inputTokens: number | null
  readonly overflow: boolean
  readonly pendingCallIds?: ReadonlySet<string>
  readonly requiredMessageIds?: ReadonlyArray<string>
  readonly cacheOptions?: Pick<ModelProviderRequest, "cacheTtl" | "cacheScope"> | undefined
  readonly signal: AbortSignal
}

const storedInputTokens = (snapshot: {
  readonly metadata: ContextCompactionSnapshot["metadata"]
}): number | null => {
  const value = snapshot.metadata.last_input_tokens
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export const makeAutomaticCompaction = ({
  store,
  models,
  events,
  diagnostics,
  inflight,
  summarize,
  commit
}: {
  readonly store: ContextCompactionStore["Service"]
  readonly models: ModelStore["Service"]
  readonly events: ChatEventStore["Service"]
  readonly diagnostics: DiagnosticsService
  readonly inflight: InFlightCompactions
  readonly summarize: (
    snapshot: ContextCompactionSnapshot,
    plan: CompactionPlan,
    signal: AbortSignal,
    cacheOptions: AutomaticCompactionInput["cacheOptions"]
  ) => Effect.Effect<string, ContextCompactionError>
  readonly commit: (
    snapshot: ContextCompactionSnapshot,
    plan: CompactionPlan,
    summary: string,
    compactionId: string
  ) => Effect.Effect<ContextCompactionCommitResult, ContextCompactionError>
}): ((
  input: AutomaticCompactionInput
) => Effect.Effect<AutomaticCompactionResult, ContextCompactionError>) => {
  const reportCompaction = (fields: {
    readonly sessionId: string
    readonly mode: CompactionMode
    readonly blockingMs: number
    readonly outcome: "launched" | "swapped" | "stale" | "compacted"
    readonly reason?: string
  }) => diagnostics.operational({ code: "context.compaction", severity: "info", ...fields })

  const announced = (
    input: AutomaticCompactionInput,
    messagesBefore: number,
    compactionId: string,
    work: Effect.Effect<ContextCompactionCommitResult, ContextCompactionError>
  ): Effect.Effect<ContextCompactionCommitResult, ContextCompactionError> =>
    Effect.acquireUseRelease(
      events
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
        ),
      () => work,
      (_, exit) => {
        const failureOutcome = input.signal.aborted ? "cancelled" : "failed"
        const outcome = Exit.isSuccess(exit) ? "succeeded" : failureOutcome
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
                  messages_before: Exit.isSuccess(exit)
                    ? exit.value.messagesBefore
                    : messagesBefore,
                  messages_after: Exit.isSuccess(exit) ? exit.value.messagesAfter : messagesBefore
                },
                runId: input.runId,
                admission: "detached"
              }
            ]
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not record compaction completion", cause)
            ),
            Effect.asVoid
          )
      }
    )

  const blocking = new Set<string>()
  const snapshotIncludesRunHistory = (
    snapshot: ContextCompactionSnapshot,
    input: AutomaticCompactionInput
  ): boolean => {
    if (input.requiredMessageIds === undefined) return true
    const active = new Set(snapshot.activeMessageIds)
    return input.requiredMessageIds.every((id) => active.has(id))
  }

  const snapshotFor = (input: AutomaticCompactionInput) =>
    store
      .snapshot({ sessionId: input.sessionId, runId: input.runId })
      .pipe(
        Effect.mapError((cause) => mapCompactionError("automatic", undefined, undefined, cause))
      )

  const launch = Effect.fn("ContextCompaction.launchInFlight")(function* (
    input: AutomaticCompactionInput,
    loaded: ContextCompactionSnapshot | null
  ) {
    const snapshot = loaded ?? (yield* snapshotFor(input))
    const plan = planCompaction(
      snapshot.messages,
      snapshot.ownerWords,
      COMPACTION_KEEP_RATIO,
      input.pendingCallIds
    )
    if (plan === null || !snapshotIncludesRunHistory(snapshot, input)) return
    const job = inflight.start({
      snapshot,
      plan,
      stopWhen: input.signal,
      summarize: (signal) =>
        Effect.runPromise(summarize(snapshot, plan, signal, input.cacheOptions), { signal })
    })
    if (job !== undefined)
      yield* reportCompaction({
        sessionId: input.sessionId,
        mode: COMPACTION_MODE.none,
        blockingMs: 0,
        outcome: "launched"
      })
  })

  const swapInFlight = Effect.fn("ContextCompaction.swapInFlight")(function* (
    input: AutomaticCompactionInput,
    job: InFlightJob,
    summary: string,
    mode: CompactionMode,
    startedAt: number
  ) {
    const swap = Effect.gen(function* () {
      const fresh = yield* snapshotFor(input)
      const rebased = rebaseInFlight(job, fresh, input.pendingCallIds)
      if (rebased.kind === "stale") {
        yield* reportCompaction({
          sessionId: input.sessionId,
          mode,
          blockingMs: (yield* Clock.currentTimeMillis) - startedAt,
          outcome: "stale",
          reason: rebased.reason
        })
        return undefined
      }
      if (input.signal.aborted || inflight.current(input.sessionId)?.job !== job) return undefined
      if (!snapshotIncludesRunHistory(fresh, input)) return undefined
      const compactionId = randomUUID()
      return yield* announced(
        input,
        fresh.activeMessageIds.length,
        compactionId,
        commit(fresh, rebased.plan, summary, compactionId)
      )
    })
    const committed = yield* swap.pipe(
      Effect.retry({
        times: 2,
        while: (cause) => cause.reason === CONTEXT_COMPACTION_FAILURE.conflict
      }),
      Effect.ensuring(Effect.sync(() => inflight.discard(input.sessionId, job))),
      Effect.catchTag("ContextCompactionError", (cause) =>
        cause.reason === CONTEXT_COMPACTION_FAILURE.conflict ||
        cause.reason === CONTEXT_COMPACTION_FAILURE.invalid
          ? Effect.succeed(undefined)
          : Effect.fail(cause)
      )
    )
    if (committed === undefined) return undefined
    const blockingMs = (yield* Clock.currentTimeMillis) - startedAt
    yield* reportCompaction({
      sessionId: input.sessionId,
      mode,
      blockingMs,
      outcome: "swapped"
    })
    return {
      mode,
      blockingMs,
      messages: committed.messages
    } satisfies AutomaticCompactionResult
  })

  const run = Effect.fn("ContextCompaction.automatic")(function* (input: AutomaticCompactionInput) {
    const startedAt = yield* Clock.currentTimeMillis
    const uncompacted = Effect.map(Clock.currentTimeMillis, (now): AutomaticCompactionResult => ({
      mode: COMPACTION_MODE.none,
      blockingMs: now - startedAt
    }))
    if (input.signal.aborted) return yield* uncompacted
    const ready = inflight.current(input.sessionId)
    if (ready?.kind === "settled") {
      const swapped = yield* swapInFlight(
        input,
        ready.job,
        ready.summary,
        COMPACTION_MODE.asyncInflight,
        startedAt
      )
      if (swapped !== undefined) return swapped
    }
    const measured = yield* store
      .measure({ sessionId: input.sessionId, runId: input.runId })
      .pipe(
        Effect.mapError((cause) => mapCompactionError("automatic", undefined, undefined, cause))
      )
    const reported = input.inputTokens ?? storedInputTokens(measured)
    const loaded = reported === null ? yield* snapshotFor(input) : null
    const inputTokens = reported ?? (loaded === null ? 0 : estimateHistoryTokens(loaded.messages))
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
    const trigger = effectiveCompactionTrigger({
      hardLimit: budget.hard_limit,
      compactionTrigger: budget.compaction_trigger
    })
    const running = inflight.current(input.sessionId)
    if (!input.overflow && inputTokens < trigger) {
      if (running === undefined && inputTokens >= softCompactionTrigger(trigger))
        yield* launch(input, loaded)
      return yield* uncompacted
    }
    const snapshot = loaded ?? (yield* snapshotFor(input))
    if (
      running !== undefined &&
      rebaseInFlight(running.job, snapshot, input.pendingCallIds).kind === "stale"
    )
      inflight.discard(input.sessionId, running.job)
    else if (running !== undefined) {
      const outcome = yield* Effect.promise((signal) =>
        inflight.await(running.job, AbortSignal.any([input.signal, signal]))
      )
      if (outcome.kind === "summarized") {
        const swapped = yield* swapInFlight(
          input,
          running.job,
          outcome.summary,
          COMPACTION_MODE.syncBlocking,
          startedAt
        )
        if (swapped !== undefined) return swapped
      }
      inflight.discard(input.sessionId, running.job)
      if (input.signal.aborted) return yield* uncompacted
    }
    const current = running === undefined ? snapshot : yield* snapshotFor(input)
    const plan = planCompaction(
      current.messages,
      current.ownerWords,
      COMPACTION_KEEP_RATIO,
      input.pendingCallIds
    )
    if (plan === null || input.signal.aborted || !snapshotIncludesRunHistory(current, input))
      return yield* uncompacted
    const compactionId = randomUUID()
    const committed = yield* announced(
      input,
      current.activeMessageIds.length,
      compactionId,
      Effect.gen(function* () {
        const summary = yield* summarize(current, plan, input.signal, input.cacheOptions)
        if (input.signal.aborted) return yield* Effect.interrupt
        return yield* commit(current, plan, summary, compactionId)
      })
    )
    const blockingMs = (yield* Clock.currentTimeMillis) - startedAt
    yield* reportCompaction({
      sessionId: input.sessionId,
      mode: COMPACTION_MODE.syncBlocking,
      blockingMs,
      outcome: "compacted"
    })
    return {
      mode: COMPACTION_MODE.syncBlocking,
      blockingMs,
      messages: committed.messages
    } satisfies AutomaticCompactionResult
  })
  return (input) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        if (blocking.has(input.sessionId)) return false
        blocking.add(input.sessionId)
        return true
      }),
      (acquired) =>
        acquired ? run(input) : Effect.succeed({ mode: COMPACTION_MODE.none, blockingMs: 0 }),
      (acquired) =>
        Effect.sync(() => {
          if (acquired) blocking.delete(input.sessionId)
        })
    )
}
