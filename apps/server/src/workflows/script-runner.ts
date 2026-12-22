import type { JsonObject } from "@arden-hq/loop"
import {
  MESSAGE_PREVIEW,
  WORKFLOW_EFFECT,
  WORKFLOW_ERROR_CODE,
  WORKFLOW_STATUS,
  recoverBy,
  type WorkflowStatus
} from "@arden-hq/protocol/workflows"
import { sleep } from "@arden-hq/std/sleep"
import { Cause, Context, Effect, FiberSet, Layer, Option, type Scope } from "effect"
import { ManagedOutputs } from "../artifacts/managed-output/managed-output.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import { RecordedToolPause } from "../execution/recorded-tool-pause.js"
import { RETRY_VERDICT, ScriptJournal } from "../persistence/scripts/journal.js"
import { ScriptResults } from "../persistence/scripts/results.js"
import { SavedScriptStore } from "../persistence/scripts/saved-store.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import {
  ScriptStore,
  ScriptStoreError,
  type ScriptRecord,
  type ScriptSettlement
} from "../persistence/scripts/store.js"
import { outboxRetryDelayMs } from "../runtime/outbox.js"
import { drainScriptResults } from "./delivery.js"
import { ScriptShutdown, type ScriptHost } from "./runtime/contract.js"
import { mergeScriptProgressTools, SCRIPT_PROGRESS_STATUS } from "./runtime/nested-trace.js"
import {
  SCRIPT_OUTCOME_STATUS,
  type ScriptOutcome,
  type ScriptProgress
} from "./runtime/script-outcome.js"
import { createRootRunBudgetStore, type RootRunBudgetStore } from "./root-budget.js"
import {
  createCodeModeReplPool,
  replIdleTtlMs,
  type CodeModeReplPool
} from "./runtime/code-mode-repl.js"
import { createSessionScratchStore, type SessionScratchStore } from "./runtime/session-scratch.js"
import { executeScriptAttempt, type AdoptedScript } from "./script-attempt.js"
import { ScriptSuspended, type ScriptSuspension } from "./runtime/script-durable.js"
import { scriptEventReach } from "./durable-host.js"
import {
  SCRIPT_PARKING,
  ScriptDurability,
  ScriptSessionKv
} from "../persistence/scripts/durable.js"
import { iso, ServerClock } from "../runtime/clock.js"
import { DELIVERY_OUTBOX, DeliveryScheduler } from "../runtime/delivery-scheduler.js"

const MAX_AUTO_RETRIES = 3

type Resume = { readonly kind: "wake" | "restart" }

type AttemptStep =
  | { readonly kind: "settle"; readonly settlement: ScriptSettlement }
  | { readonly kind: "retry"; readonly delayMs: number; readonly counted: boolean }

interface ScriptBinding {
  readonly run: ServerToolRun
  readonly host: ScriptHost
}

export interface ScriptProgressSnapshot extends ScriptProgress {
  readonly logs: ReadonlyArray<string>
}

const emptyProgress: ScriptProgressSnapshot = {
  phases: [],
  agents: [],
  tools: [],
  logs: []
}

export const detachedScriptData = (input: {
  readonly workflowRef: string
  readonly version: number
  readonly attempt: number
  readonly status: WorkflowStatus
  readonly progress: ScriptProgressSnapshot
}): JsonObject => ({
  kind: "code_mode",
  phase_entries: [...(input.progress.phase_entries ?? [])],
  phases: [...input.progress.phases],
  agents: input.progress.agents.map((agent) => ({ ...agent })),
  tools: input.progress.tools.map((tool) => ({ ...tool })),
  deliverables: (input.progress.deliverables ?? []).map((deliverable) => ({ ...deliverable })),
  ...(input.progress.subcalls === undefined ? {} : { subcalls: { ...input.progress.subcalls } }),
  ...(input.progress.repl_reset === undefined ? {} : { repl_reset: input.progress.repl_reset }),
  logs: [...input.progress.logs],
  detached: {
    workflow_ref: input.workflowRef,
    version: input.version,
    attempt: input.attempt,
    status: input.status
  }
})

export const statusLine = (status: WorkflowStatus): string => {
  switch (status) {
    case WORKFLOW_STATUS.succeeded:
      return "Script finished"
    case WORKFLOW_STATUS.failed:
      return "Script failed"
    case WORKFLOW_STATUS.cancelled:
      return "Script cancelled"
    case WORKFLOW_STATUS.needs_attention:
      return "Script stopped for review"
    case WORKFLOW_STATUS.queued:
    case WORKFLOW_STATUS.running:
    case WORKFLOW_STATUS.needs_input:
    case WORKFLOW_STATUS.cancelling:
      return "Script running"
  }
}

type DriveStart =
  | {
      readonly kind: "run"
      readonly adopted: AdoptedScript | undefined
      readonly progress: ScriptProgressSnapshot
    }
  | Resume

const waitingLine = (suspension: Extract<ScriptSuspension, { readonly kind: "wait" }>): string => {
  if (suspension.wait.kind === "sleep") return `Waiting until ${iso(suspension.wait.wakeAtMs)}`
  return suspension.wait.timeoutAtMs === undefined
    ? `Waiting for ${suspension.wait.filter.topic}`
    : `Waiting for ${suspension.wait.filter.topic} until ${iso(suspension.wait.timeoutAtMs)}`
}

interface LiveScript {
  readonly controller: AbortController
  readonly binding: ScriptBinding
}

interface ScriptRunnerShape {
  readonly owns: (ref: string) => boolean
  readonly scratch?: SessionScratchStore
  readonly repls?: CodeModeReplPool
  readonly budgets?: RootRunBudgetStore
  readonly start: (input: {
    readonly record: ScriptRecord
    readonly binding: ScriptBinding
    readonly adopted: AdoptedScript
    readonly progress: ScriptProgressSnapshot
  }) => Effect.Effect<void>
  readonly resume: (input: {
    readonly record: ScriptRecord
    readonly binding: ScriptBinding
  }) => Effect.Effect<void, ScriptStoreError>
  readonly retry: (input: {
    readonly ref: string
    readonly expectedVersion: number
    readonly binding: ScriptBinding
  }) => Effect.Effect<ScriptRecord, ScriptStoreError>
  readonly cancel: (input: {
    readonly ref: string
    readonly cancelAgent: (input: { readonly runId: string }) => Promise<void>
  }) => Effect.Effect<ScriptRecord, ScriptStoreError>
  readonly cancelFenced: (input: {
    readonly cancelAgent: (input: { readonly runId: string }) => Promise<void>
  }) => Effect.Effect<void, ScriptStoreError>
}

const journalFailure = (ref: string) => (cause: unknown) =>
  new ScriptStoreError({
    reason: "storage",
    message: "The script's journal could not be read",
    ref,
    cause
  })

const makeScriptRunner = Effect.fn("ScriptRunner.make")(function* (): Effect.fn.Return<
  ScriptRunnerShape,
  never,
  ScriptStore | ScriptJournal | ScriptResults | ManagedOutputs | Scope.Scope
> {
  const store = yield* ScriptStore
  const journal = yield* ScriptJournal
  const results = yield* ScriptResults
  const outputs = yield* ManagedOutputs
  const savedScripts = Option.getOrUndefined(yield* Effect.serviceOption(SavedScriptStore))
  const sessions = Option.getOrUndefined(yield* Effect.serviceOption(SessionQueries))
  const durability = Option.getOrUndefined(yield* Effect.serviceOption(ScriptDurability))
  const kv = Option.getOrUndefined(yield* Effect.serviceOption(ScriptSessionKv))
  const clock = yield* ServerClock
  const scheduler = yield* DeliveryScheduler
  const fibers = yield* FiberSet.make<void, never>()
  const live = new Map<string, LiveScript>()
  const budgets = createRootRunBudgetStore(store)
  const repls = createCodeModeReplPool()
  yield* Effect.addFinalizer(() => Effect.promise(() => repls.disposeAll()))
  const sessionScratch = createSessionScratchStore({
    persistence:
      kv === undefined
        ? undefined
        : {
            load: (sessionId) => Effect.runPromise(kv.load(sessionId)),
            commit: (sessionId, ops) =>
              Effect.runPromise(kv.commit({ sessionId, ops, now: clock.now() }))
          }
  })
  const origin = (record: ScriptRecord) => ({
    originRunId: record.originRunId,
    originToolCallId: record.originToolCallId
  })

  const drive = async (
    initial: ScriptRecord,
    binding: ScriptBinding,
    start: DriveStart,
    shutdown: AbortSignal,
    self: LiveScript
  ): Promise<void> => {
    const controller = self.controller
    const stopForShutdown = (): void => controller.abort(new ScriptShutdown())
    if (shutdown.aborted) stopForShutdown()
    else shutdown.addEventListener("abort", stopForShutdown, { once: true })
    let record = initial
    let next = start
    let progress = next.kind === "run" ? next.progress : emptyProgress
    let pendingProgress = Promise.resolve()
    const emit = (status: WorkflowStatus, message: string): Promise<void> => {
      const data = detachedScriptData({
        workflowRef: record.ref,
        version: record.version,
        attempt: record.attempt,
        status,
        progress
      })
      const identity = { ref: record.ref, attempt: record.attempt }
      pendingProgress = pendingProgress.then(async () => {
        await Effect.runPromise(
          store.progress({
            ...identity,
            data
          })
        )
        await binding.run
          .emitToolProgress({ toolCallId: record.originToolCallId, message, data })
          .catch(() => undefined)
      })
      void pendingProgress.catch(() => undefined)
      return pendingProgress
    }
    const stopped = async (): Promise<void> => {
      if (controller.signal.reason instanceof ScriptShutdown) return
      const cancelled = await Effect.runPromise(store.get(record.ref)).catch(() => undefined)
      if (cancelled === undefined) return
      record = cancelled
      await emit(cancelled.status, statusLine(cancelled.status))
    }
    try {
      while (!controller.signal.aborted) {
        const attempted =
          next.kind !== "run"
            ? next
            : await runAttempt(record, binding, next.adopted, controller.signal, {
                onProgress: (current) => {
                  const replReset = current.repl_reset ?? progress.repl_reset
                  progress = {
                    ...current,
                    tools: mergeScriptProgressTools(progress.tools, current.tools),
                    ...(replReset === undefined ? {} : { repl_reset: replReset }),
                    logs: progress.logs
                  }
                  const done = current.agents.filter(
                    (agent) => agent.status === SCRIPT_PROGRESS_STATUS.completed
                  )
                  void emit(
                    "running",
                    current.agents.length > 0
                      ? `${done.length}/${current.agents.length} agents done`
                      : (current.phases.at(-1) ?? "Running")
                  )
                },
                onOutcome: (outcome: ScriptOutcome) => {
                  const deliverables = outcome.deliverables ?? progress.deliverables
                  const subcalls = outcome.subcalls ?? progress.subcalls
                  const replReset = outcome.repl_reset ?? progress.repl_reset
                  const tools =
                    outcome.tools.length > 0
                      ? mergeScriptProgressTools(progress.tools, outcome.tools)
                      : progress.tools
                  progress = {
                    phase_entries: outcome.phase_entries ?? progress.phase_entries ?? [],
                    phases: outcome.phases.length ? [...outcome.phases] : progress.phases,
                    agents:
                      outcome.status === SCRIPT_OUTCOME_STATUS.failed && outcome.agents.length
                        ? [...outcome.agents]
                        : progress.agents,
                    tools,
                    ...(deliverables === undefined ? {} : { deliverables: [...deliverables] }),
                    ...(subcalls === undefined ? {} : { subcalls: { ...subcalls } }),
                    ...(replReset === undefined ? {} : { repl_reset: replReset }),
                    logs: [...outcome.logs]
                  }
                },
                onStart: () => void emit("running", "Script started")
              }).catch((cause: unknown) => {
                if (cause instanceof ScriptSuspended) return cause.suspension
                throw cause
              })
        if (controller.signal.aborted) return await stopped()
        if ("kind" in attempted && attempted.kind === "wait") {
          await emit("running", waitingLine(attempted))
          return
        }
        if ("kind" in attempted && attempted.kind === "continued") {
          record = await Effect.runPromise(
            store.nextAttempt({ ref: record.ref, attempt: record.attempt, auto: false })
          )
          progress = emptyProgress
          next = { kind: "run", adopted: undefined, progress }
          continue
        }
        if (!("kind" in attempted)) await emit("running", "Attempt finished")
        const step = await nextStep(record, attempted)
        if (step.kind === "retry" && step.delayMs > 0)
          await sleep(step.delayMs, controller.signal).catch(() => undefined)
        if (controller.signal.aborted) return await stopped()
        if (step.kind === "retry") {
          record = await Effect.runPromise(
            store.nextAttempt({ ref: record.ref, attempt: record.attempt, auto: step.counted })
          )
          progress = emptyProgress
          next = { kind: "run", adopted: undefined, progress }
          continue
        }
        const settled = await Effect.runPromise(
          store.settle({ ref: record.ref, attempt: record.attempt, settlement: step.settlement })
        )
        if (settled === undefined) return
        record = settled
        await emit(settled.status, statusLine(settled.status))
        await Effect.runPromise(
          drainScriptResults({ results, limit: 25, send: binding.run.sendMessage, outputs }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("A script result is waiting for its next send", cause)
            )
          )
        )
        return
      }
    } catch (cause) {
      if (!(cause instanceof RecordedToolPause)) throw cause
      await emit("needs_input", "Waiting for approval")
    } finally {
      shutdown.removeEventListener("abort", stopForShutdown)
    }
  }

  const runAttempt = async (
    record: ScriptRecord,
    binding: ScriptBinding,
    adopted: AdoptedScript | undefined,
    signal: AbortSignal,
    hooks: {
      readonly onProgress: (progress: ScriptProgress) => void
      readonly onOutcome: (outcome: ScriptOutcome) => void
      readonly onStart: () => void
    }
  ): Promise<ScriptSettlement> => {
    hooks.onStart()
    const definition =
      adopted === undefined
        ? await Effect.runPromise(journal.definition(origin(record))).catch(() => undefined)
        : undefined
    const header =
      adopted === undefined && sessions !== undefined
        ? await Effect.runPromise(sessions.loadHistoryHeader(record.originSessionId), {
            signal
          }).catch(() => null)
        : null
    return executeScriptAttempt({
      origin: origin(record),
      attempt: record.attempt,
      definition,
      profileHash: record.profileHash,
      host: binding.host,
      journal,
      savedScripts,
      savedScriptRef: record.savedScriptRef,
      sessionId: record.originSessionId,
      scratch: sessionScratch,
      repls: { pool: repls, idleTtlMs: replIdleTtlMs(binding.run.authority.delegation.depth) },
      rootBudget: budgets.forRun(binding.run),
      durable:
        durability === undefined
          ? undefined
          : { durability, clock, reach: scriptEventReach(binding.run) },
      spaceScope: { spaceId: header?.spaceId ?? null },
      signal,
      adopted,
      onProgress: hooks.onProgress,
      onOutcome: hooks.onOutcome
    })
  }

  const nextStep = async (
    record: ScriptRecord,
    result: ScriptSettlement | Resume
  ): Promise<AttemptStep> => {
    const resuming = "kind" in result
    if (!resuming) {
      const transient =
        result.status === WORKFLOW_STATUS.failed &&
        result.error?.retryable === true &&
        (result.error.code === WORKFLOW_ERROR_CODE.agent_failed ||
          result.error.code === WORKFLOW_ERROR_CODE.interrupted)
      if (!transient || record.autoRetries >= MAX_AUTO_RETRIES)
        return { kind: "settle", settlement: result }
    }
    const verdict = await Effect.runPromise(
      journal.retryVerdict(origin(record), resuming ? "resume" : "retry")
    ).catch(() => undefined)
    if (verdict?.kind === RETRY_VERDICT.allow) {
      if (resuming && result.kind === "wake") return { kind: "retry", delayMs: 0, counted: false }
      return {
        kind: "retry",
        delayMs: outboxRetryDelayMs(resuming ? 1 : record.autoRetries + 1),
        counted: !resuming
      }
    }
    let failure = "The script could not resume"
    if (!resuming) failure = result.error?.message ?? "The script failed"
    else if (result.kind === "restart") failure = "Arden restarted while the script was running"
    return {
      kind: "settle",
      settlement: {
        ...(resuming ? { value: null, sourceRefs: [] } : result),
        status: "needs_attention",
        error: {
          code: "uncertain_effect",
          message:
            verdict === undefined
              ? `${failure}. Arden could not check what earlier steps changed.`
              : `${failure}. An earlier step ${
                  verdict.effect === WORKFLOW_EFFECT.applied ? "changed" : "may have changed"
                } something outside Arden.`,
          retryable: false,
          recovery: recoverBy("check what changed and run only the unfinished steps"),
          preview: MESSAGE_PREVIEW
        }
      }
    }
  }

  const fork = (record: ScriptRecord, binding: ScriptBinding, start: DriveStart) =>
    Effect.suspend(() => {
      if (live.has(record.ref)) return Effect.void
      const self: LiveScript = { controller: new AbortController(), binding }
      live.set(record.ref, self)
      return FiberSet.run(
        fibers,
        Effect.promise((shutdown) => drive(record, binding, start, shutdown, self)).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning("A detached script stopped without settling", {
                  ref: record.ref,
                  cause
                })
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (live.get(record.ref) === self) live.delete(record.ref)
            }).pipe(Effect.andThen(scheduler.notify(DELIVERY_OUTBOX.scriptWaits)))
          )
        )
      ).pipe(Effect.asVoid)
    })

  const start: ScriptRunnerShape["start"] = (input) =>
    live.has(input.record.ref) || input.record.status !== WORKFLOW_STATUS.running
      ? Effect.void
      : fork(input.record, input.binding, {
          kind: "run",
          adopted: input.adopted,
          progress: input.progress
        })

  const resume: ScriptRunnerShape["resume"] = Effect.fn("ScriptRunner.resume")(function* (input) {
    if (live.has(input.record.ref)) return
    const record = yield* store.get(input.record.ref)
    if (record.status !== WORKFLOW_STATUS.running) return
    const parking =
      durability === undefined
        ? SCRIPT_PARKING.none
        : yield* durability.parking(record.ref).pipe(Effect.mapError(journalFailure(record.ref)))
    if (parking === SCRIPT_PARKING.waiting) return
    if (
      yield* journal
        .awaitingDecision(origin(record))
        .pipe(Effect.mapError(journalFailure(record.ref)))
    )
      return
    const children = yield* journal
      .agents(origin(record))
      .pipe(Effect.mapError(journalFailure(record.ref)))
    if (children.some((child) => child.status === "running")) return
    yield* fork(record, input.binding, {
      kind: parking === SCRIPT_PARKING.woken ? "wake" : "restart"
    })
  })

  const retry: ScriptRunnerShape["retry"] = Effect.fn("ScriptRunner.retry")(function* (input) {
    const current = yield* store.get(input.ref)
    const verdict = yield* journal
      .retryVerdict(origin(current), "retry")
      .pipe(Effect.mapError(journalFailure(input.ref)))
    if (verdict.kind === RETRY_VERDICT.refuse) {
      return yield* new ScriptStoreError({
        reason: "unsafe_retry",
        message:
          verdict.effect === WORKFLOW_EFFECT.applied
            ? "The script is not run again: an earlier step changed something outside Arden"
            : "The script is not run again: an earlier step may have changed something outside Arden",
        ref: input.ref
      })
    }
    const record = yield* store.retry({ ref: input.ref, expectedVersion: input.expectedVersion })
    yield* fork(record, input.binding, {
      kind: "run",
      adopted: undefined,
      progress: emptyProgress
    })
    return record
  })

  const cancel: ScriptRunnerShape["cancel"] = Effect.fn("ScriptRunner.cancel")(function* (input) {
    const record = yield* store.cancel(input.ref)
    if (record.status !== WORKFLOW_STATUS.cancelled) return record
    const running = live.get(input.ref)
    running?.controller.abort(new DOMException("Script cancelled", "AbortError"))
    const runIds = yield* journal
      .activeChildRuns(origin(record))
      .pipe(Effect.catchCause(() => Effect.succeed([])))
    const cancelAgent = running?.binding.run.cancelAgent ?? input.cancelAgent
    yield* Effect.promise(() => Promise.allSettled(runIds.map((runId) => cancelAgent({ runId }))))
    return record
  })

  const cancelFenced: ScriptRunnerShape["cancelFenced"] = Effect.fn("ScriptRunner.cancelFenced")(
    function* (input) {
      for (const record of yield* store.runningOfFencedRuns())
        yield* cancel({ ref: record.ref, cancelAgent: input.cancelAgent })
    }
  )

  return {
    start,
    resume,
    retry,
    cancel,
    cancelFenced,
    owns: (ref) => live.has(ref),
    scratch: sessionScratch,
    repls,
    budgets
  }
})

export class ScriptRunner extends Context.Service<ScriptRunner, ScriptRunnerShape>()(
  "@arden-hq/server/workflows/ScriptRunner"
) {
  static readonly layer: Layer.Layer<
    ScriptRunner,
    never,
    ScriptStore | ScriptJournal | ScriptResults | ManagedOutputs
  > = Layer.effect(ScriptRunner, makeScriptRunner())
}
