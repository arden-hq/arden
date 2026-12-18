import { ToolExecutionError } from "@arden-hq/loop"
import { NESTING } from "../persistence/tools/tool-roles.js"
import {
  MESSAGE_PREVIEW,
  NO_RECOVERY,
  WORKFLOW_PREVIEW,
  WORKFLOW_EFFECT,
  WORKFLOW_ERROR_CODE,
  WORKFLOW_STATUS,
  recoverBy,
  type WorkflowEffectDisposition,
  type WorkflowError,
  type WorkflowErrorCode,
  type WorkflowRecovery,
  type WorkflowSourceRef
} from "@arden-hq/protocol/workflows"
import { Effect, type Schema } from "effect"

import { errorMessage } from "@arden-hq/std/errors"
import { RecordedToolPause } from "../execution/recorded-tool-pause.js"
import type {
  ScriptDefinition,
  ScriptJournal,
  ScriptOrigin
} from "../persistence/scripts/journal.js"
import type { SavedScriptDetail, SavedScriptStore } from "../persistence/scripts/saved-store.js"
import type { ScriptSettlement } from "../persistence/scripts/store.js"
import { scriptAgentKey } from "../persistence/workflows/script-identity.js"
import { addSourceRefs } from "../persistence/workflows/source-refs.js"
import {
  CHILD_ATTEMPT,
  type ScriptAgentChildAttemptEvent,
  type ScriptAgentObserver,
  type ScriptAgentRequest,
  type ScriptHost
} from "./runtime/contract.js"
import { AGENT_REUSE, NESTED_RETRY } from "../persistence/sqlite/script-store.js"
import { executeScript, type ScriptOptions } from "./runtime/script-runtime.js"
import { journaledDecisions, makeDeciderLedger } from "./runtime/script-rlm.js"
import type { SessionScratchStore } from "./runtime/session-scratch.js"
import { ScriptSuspended, scriptSegmentPrefix } from "./runtime/script-durable.js"
import type { ScriptDurability } from "../persistence/scripts/durable.js"
import type { ScriptEventReach } from "../persistence/scripts/event-access.js"
import type { WallClock } from "../runtime/clock.js"
import { makeDurableHost } from "./durable-host.js"
import { scriptReference } from "./identity.js"
import {
  renderScriptDeliverables,
  SCRIPT_OUTCOME_STATUS,
  scriptChangeNote,
  scriptRecoveryNote,
  type ScriptOutcome,
  type ScriptProgress
} from "./runtime/script-outcome.js"
import {
  allowedToolFilter,
  createRunStateLedger,
  createSharedLaunchBudget,
  flushStateLedgerOnOutcome,
  guardAgentCaller,
  loadSavedScriptDetail,
  makeSubScriptRunner,
  recordSavedScriptOutcome
} from "./saved-script-exec.js"

const toolRefusal = (message: string, preview?: string): ToolExecutionError =>
  new ToolExecutionError(
    message,
    preview === undefined ? { retryable: false } : { preview, retryable: false }
  )

export interface AdoptedScript {
  readonly adopt: (input: {
    readonly agent: (
      request: ScriptAgentRequest,
      observer: ScriptAgentObserver
    ) => Promise<Schema.Json>
    readonly signal: AbortSignal
    readonly onProgress: (progress: ScriptProgress) => void
  }) => Promise<ScriptOutcome>
}

export interface ScriptAttemptOptions {
  readonly origin: ScriptOrigin
  readonly attempt: number
  readonly definition: ScriptDefinition | undefined
  readonly profileHash: string
  readonly host: ScriptHost
  readonly journal: ScriptJournal["Service"]
  readonly savedScripts?: SavedScriptStore["Service"] | undefined
  readonly savedScriptRef?: string | undefined
  readonly sessionId?: string | undefined
  readonly scratch?: SessionScratchStore | undefined
  readonly durable?:
    | {
        readonly durability: ScriptDurability["Service"]
        readonly clock: WallClock
        readonly reach: ScriptEventReach
      }
    | undefined
  readonly spaceScope?: { readonly spaceId: string | null } | undefined
  readonly signal: AbortSignal
  readonly adopted: AdoptedScript | undefined
  readonly onProgress: (progress: ScriptProgress) => void
  readonly onOutcome: (outcome: ScriptOutcome) => void
}

type ChildFailureEvent = Extract<ScriptAgentChildAttemptEvent, { readonly error: string }>

const isChildFailureEvent = (event: ScriptAgentChildAttemptEvent): event is ChildFailureEvent =>
  "error" in event

const isUnsafe = (effect: WorkflowEffectDisposition): effect is "applied" | "unknown" =>
  effect === WORKFLOW_EFFECT.applied || effect === WORKFLOW_EFFECT.unknown

const recoveryAction = (retryable: boolean): WorkflowRecovery =>
  retryable ? recoverBy("retry") : NO_RECOVERY

const childErrorCode = (status: ChildFailureEvent["status"]): WorkflowErrorCode => {
  switch (status) {
    case CHILD_ATTEMPT.invalidOutput:
      return "schema_invalid"
    case CHILD_ATTEMPT.interrupted:
    case CHILD_ATTEMPT.cancelled:
      return status
    case CHILD_ATTEMPT.failed:
    case CHILD_ATTEMPT.launchFailed:
      return "agent_failed"
  }
}

const eventError = (event: ChildFailureEvent): WorkflowError => ({
  code: childErrorCode(event.status),
  message: event.error,
  retryable: event.retryable,
  recovery: recoveryAction(event.retryable),
  preview: MESSAGE_PREVIEW
})

const refusedStepError = (
  step: "agent" | "call",
  effect: "applied" | "unknown"
): WorkflowError => ({
  code: "uncertain_effect",
  message:
    effect === WORKFLOW_EFFECT.applied
      ? `An earlier run of this ${step} changed something outside Arden, so it does not run again`
      : `An earlier run of this ${step} may have changed something outside Arden, so it does not run again`,
  retryable: false,
  recovery: recoverBy("review what it changed before running it again"),
  preview: MESSAGE_PREVIEW
})

const agentFailure = (
  cause: unknown,
  signal: AbortSignal,
  effect: WorkflowEffectDisposition,
  lastEvent: ScriptAgentChildAttemptEvent | undefined
): { readonly uncertain: boolean; readonly error: WorkflowError } => {
  if (isUnsafe(effect)) {
    return {
      uncertain: true,
      error: {
        code: "uncertain_effect",
        message: errorMessage(cause, "A script agent stopped after it may have changed something"),
        retryable: false,
        recovery: recoverBy("review what the agent changed before retrying"),
        preview: MESSAGE_PREVIEW
      }
    }
  }
  if (signal.aborted) {
    return {
      uncertain: false,
      error: {
        code: "cancelled",
        message: "The script agent was cancelled",
        retryable: false,
        recovery: NO_RECOVERY,
        preview: MESSAGE_PREVIEW
      }
    }
  }
  if (lastEvent !== undefined && isChildFailureEvent(lastEvent)) {
    return { uncertain: false, error: eventError(lastEvent) }
  }
  const retryable = cause instanceof ToolExecutionError && cause.retryable === true
  return {
    uncertain: false,
    error: {
      code: "agent_failed",
      message: errorMessage(cause, "A script agent failed"),
      retryable,
      recovery: recoveryAction(retryable),
      preview: MESSAGE_PREVIEW
    }
  }
}

const outcomeError = (outcome: Extract<ScriptOutcome, { readonly status: "failed" }>) =>
  ({
    code: outcome.error.code,
    message: outcome.error.message,
    retryable: outcome.error.retryable,
    recovery: recoveryAction(outcome.error.retryable),
    preview:
      outcome.error.preview === undefined
        ? MESSAGE_PREVIEW
        : { kind: WORKFLOW_PREVIEW.line, text: outcome.error.preview }
  }) satisfies WorkflowError

const attentionPreview = (tally: {
  readonly started: number
  readonly finished: number
}): string => {
  const stopped = Math.max(1, tally.started - tally.finished)
  const total = Math.max(tally.started, stopped)
  const who = stopped === 1 ? "one" : String(stopped)
  const what = stopped === 1 ? "it" : "they"
  return `${tally.finished} of ${total} agents finished; ${who} stopped before Arden could confirm what ${what} changed`
}

const sortedProgress = (progress: ScriptProgress): ScriptProgress => ({
  ...progress,
  agents: [...progress.agents].sort((left, right) => left.index - right.index)
})

class AgentNeedsReviewError extends Error {}

const failed = (code: WorkflowErrorCode, message: string): ScriptSettlement => ({
  status: "failed",
  value: null,
  error: { code, message, retryable: false, recovery: NO_RECOVERY, preview: MESSAGE_PREVIEW },
  sourceRefs: []
})

export const executeScriptAttempt = async (
  options: ScriptAttemptOptions
): Promise<ScriptSettlement> => {
  if (options.adopted === undefined) {
    if (options.definition === undefined) {
      return failed("internal", "The script's code is no longer stored, so it cannot run again")
    }
    if (options.host.executionProfile.hash !== options.profileHash) {
      return failed("conflict", "Arden's agent setup changed since this script began")
    }
  }
  const { journal, origin } = options
  const local = new AbortController()
  const stop = (): void => local.abort(options.signal.reason)
  if (options.signal.aborted) stop()
  else options.signal.addEventListener("abort", stop, { once: true })

  const sources = new Map<string, WorkflowSourceRef>()
  const tally = { started: 0, finished: 0 }
  const inflight = new Set<Promise<unknown>>()
  const singleflight = new Map<
    string,
    { readonly specificationHash: string; readonly promise: Promise<Schema.Json> }
  >()
  let needsAttention: WorkflowError | undefined
  let lastAgentError: WorkflowError | undefined

  const runAgent = async (
    request: ScriptAgentRequest,
    runtimeObserver: ScriptAgentObserver
  ): Promise<Schema.Json> => {
    const decision = await Effect.runPromise(
      journal.agentDecision({
        ...origin,
        key: scriptAgentKey(request.logicalKey, request.specificationHash),
        schema: request.schema
      })
    ).catch((cause: unknown) => {
      throw new ToolExecutionError(errorMessage(cause, "The script's journal could not be read"), {
        preview: "Agent unavailable",
        retryable: true
      })
    })
    tally.started += 1
    if (decision.kind === AGENT_REUSE.reuse) {
      runtimeObserver.recordReuse(decision.toolCallId)
      tally.finished += 1
      addSourceRefs(sources, decision.sourceRefs)
      return decision.value
    }
    if (decision.kind === AGENT_REUSE.refuse) {
      const error = refusedStepError("agent", decision.effect)
      needsAttention ??= error
      lastAgentError = error
      throw new ToolExecutionError(error.message, { preview: "Needs review", retryable: false })
    }
    let effect: WorkflowEffectDisposition = "none"
    let lastEvent: ScriptAgentChildAttemptEvent | undefined
    const observer: ScriptAgentObserver = {
      reserveLaunch: runtimeObserver.reserveLaunch,
      recordReuse: runtimeObserver.recordReuse,
      recordChildAttempt: async (event) => {
        lastEvent = event
        await runtimeObserver.recordChildAttempt(event)
        if (
          event.status === CHILD_ATTEMPT.queued ||
          event.status === CHILD_ATTEMPT.running ||
          !("child" in event)
        )
          return
        const observed = await Effect.runPromise(journal.observeChild(event.child.runId))
        if (isUnsafe(observed.effectDisposition)) effect = observed.effectDisposition
        addSourceRefs(sources, observed.sourceRefs)
        if (isChildFailureEvent(event) && isUnsafe(effect)) {
          throw new AgentNeedsReviewError(event.error)
        }
      }
    }
    try {
      const value = await options.host.agent({ ...request, launch: decision.launch }, observer)
      tally.finished += 1
      return value
    } catch (cause) {
      const failure = agentFailure(cause, request.signal, effect, lastEvent)
      lastAgentError = failure.error
      if (failure.uncertain) needsAttention ??= failure.error
      throw cause
    }
  }

  const agent = (
    request: ScriptAgentRequest,
    observer: ScriptAgentObserver
  ): Promise<Schema.Json> => {
    const active = singleflight.get(request.logicalKey)
    if (active !== undefined && active.specificationHash === request.specificationHash) {
      return active.promise
    }
    const promise = runAgent(request, observer)
    inflight.add(promise)
    const settled = (): void => {
      inflight.delete(promise)
    }
    promise.then(settled, settled)
    if (active === undefined) {
      singleflight.set(request.logicalKey, {
        specificationHash: request.specificationHash,
        promise
      })
    }
    return promise
  }

  const makeTool =
    (
      allowed: ReadonlySet<string> | undefined,
      ownerLabel: string | undefined
    ): ScriptOptions["tool"] =>
    async (request) => {
      if (allowed !== undefined && !allowed.has(request.name)) {
        throw toolRefusal(
          `Tool "${request.name}" is not allowed by ${ownerLabel ?? "this script"}'s declared allowed_tools`,
          "Tool not allowed"
        )
      }
      const resolved = await Effect.runPromise(
        journal.nestedCall({ ...origin, toolCallId: request.toolCallId, attempt: options.attempt })
      )
      if (resolved.kind === NESTED_RETRY.refuse) {
        const error = refusedStepError("call", resolved.effect)
        needsAttention ??= error
        throw new ToolExecutionError(error.message, { preview: "Needs review", retryable: false })
      }
      request.onResolved(resolved.toolCallId)
      return options.host.tool({
        ...request,
        parent: { toolCallId: request.parentToolCallId, nesting: { kind: NESTING.code } },
        toolCallId: resolved.toolCallId,
        detached: true,
        messages: []
      })
    }

  const onProgress = (progress: ScriptProgress): void =>
    options.onProgress(sortedProgress(progress))
  let outcome: ScriptOutcome
  let loadedSaved: SavedScriptDetail | undefined
  try {
    if (options.adopted !== undefined) {
      outcome = await options.adopted.adopt({ agent, signal: local.signal, onProgress })
    } else {
      const savedStore = options.host.readOnly === true ? undefined : options.savedScripts
      const spaceScope = options.spaceScope ?? { spaceId: null }
      const refToLoad = options.savedScriptRef ?? options.definition?.script
      if (refToLoad !== undefined) {
        if (savedStore === undefined) {
          throw toolRefusal(
            "Saved scripts are not available to re-run this script",
            "Scripts unavailable"
          )
        }
        loadedSaved = await loadSavedScriptDetail(savedStore, refToLoad, local.signal, spaceScope)
      }
      const topAllowed =
        loadedSaved === undefined
          ? undefined
          : allowedToolFilter(loadedSaved.allowedTools, undefined)
      const topCallStack: ReadonlyArray<string> =
        loadedSaved === undefined ? [] : [loadedSaved.slug]
      const maxAgents = options.definition?.maxAgents ?? 0
      const sharedLaunchBudget = createSharedLaunchBudget(maxAgents)
      const topOwnerLabel = loadedSaved === undefined ? undefined : `script "${loadedSaved.slug}"`
      const durableRecord =
        options.durable === undefined ||
        options.sessionId === undefined ||
        options.host.readOnly === true
          ? undefined
          : { ref: scriptReference(origin), sessionId: options.sessionId, origin }
      const segment =
        options.durable === undefined || durableRecord === undefined
          ? undefined
          : await Effect.runPromise(options.durable.durability.segment(durableRecord))
      const segmentPrefix = scriptSegmentPrefix(segment?.segment ?? 0)
      const decider = makeDeciderLedger({
        namespace: segmentPrefix,
        settled: journaledDecisions(
          await Effect.runPromise(journal.executions(origin)).catch(() => [])
        )
      })
      const durableConfig =
        options.durable === undefined || durableRecord === undefined || segment === undefined
          ? undefined
          : { ...options.durable, record: durableRecord, segment: segment.segment }
      const stateLedger =
        savedStore === undefined
          ? undefined
          : createRunStateLedger(
              savedStore,
              local.signal,
              durableConfig === undefined
                ? undefined
                : (slug) =>
                    Effect.runPromise(
                      durableConfig.durability.savedStateSnapshot({
                        ...durableConfig.record,
                        segment: durableConfig.segment,
                        now: durableConfig.clock.now(),
                        slug
                      }),
                      { signal: local.signal }
                    )
            )
      const durableHost =
        durableConfig === undefined
          ? undefined
          : makeDurableHost({
              ...durableConfig,
              journal,
              origin,
              signal: local.signal,
              ...(stateLedger === undefined ? {} : { savedWrites: stateLedger.pendingWrites }),
              beforeSuspend: () => Promise.resolve()
            })
      const rawOutcome = await executeScript({
        code: loadedSaved !== undefined ? loadedSaved.code : (options.definition?.code ?? ""),
        args: segment?.input ?? options.definition?.args ?? {},
        durable: durableHost,
        parentToolCallId: origin.originToolCallId,
        signal: local.signal,
        maxAgents,
        sharedLaunchBudget,
        executionProfileHash: options.profileHash,
        ...(options.definition?.startedAtMs === undefined
          ? {}
          : { startedAtMs: options.definition.startedAtMs }),
        agent: guardAgentCaller(topAllowed, topOwnerLabel, agent),
        tool: makeTool(topAllowed, topOwnerLabel),
        changesState: options.host.changesState,
        ...(options.host.describe === undefined ? {} : { describe: options.host.describe }),
        ...(options.host.search === undefined ? {} : { search: options.host.search }),
        ...(options.host.list === undefined ? {} : { list: options.host.list }),
        ...(options.host.sdk === undefined ? {} : { sdk: options.host.sdk }),
        concurrencyGroup: options.host.concurrencyGroup,
        rlm: options.host.rlm,
        decider,
        ...(loadedSaved !== undefined && stateLedger !== undefined
          ? { state: stateLedger.bridgeFor(loadedSaved.slug) }
          : {}),
        ...(options.host.readOnly !== true &&
        loadedSaved === undefined &&
        options.scratch !== undefined &&
        options.sessionId !== undefined
          ? { scratch: options.scratch.forSession(options.sessionId) }
          : {}),
        ...(savedStore === undefined || stateLedger === undefined
          ? {}
          : {
              subScript: makeSubScriptRunner({
                savedScripts: savedStore,
                callStack: topCallStack,
                parentAllowed: topAllowed,
                depth: 0,
                parentToolCallId: origin.originToolCallId,
                callIdPrefix: segmentPrefix,
                spaceScope,
                stateLedger,
                sharedLaunchBudget,
                maxAgents,
                executionProfileHash: options.profileHash,
                ...(options.definition?.startedAtMs === undefined
                  ? {}
                  : { startedAtMs: options.definition.startedAtMs }),
                changesState: options.host.changesState,
                ...(options.host.describe === undefined ? {} : { describe: options.host.describe }),
                ...(options.host.search === undefined ? {} : { search: options.host.search }),
                ...(options.host.list === undefined ? {} : { list: options.host.list }),
                ...(options.host.sdk === undefined ? {} : { sdk: options.host.sdk }),
                concurrencyGroup: options.host.concurrencyGroup,
                ...(options.host.rlm === undefined ? {} : { rlm: options.host.rlm }),
                decider,
                makeTool,
                agent
              })
            }),
        onProgress
      })
      outcome =
        stateLedger === undefined
          ? rawOutcome
          : await flushStateLedgerOnOutcome(rawOutcome, stateLedger)
      if (loadedSaved !== undefined && savedStore !== undefined) {
        await recordSavedScriptOutcome(savedStore, loadedSaved.slug, outcome)
      }
    }
  } catch (cause) {
    if (cause instanceof RecordedToolPause || cause instanceof ScriptSuspended) throw cause
    const cancelled = options.signal.aborted
    outcome = {
      status: "failed",
      error: {
        code: cancelled ? "cancelled" : "internal",
        message: errorMessage(cause, "The script stopped unexpectedly"),
        retryable: !cancelled
      },
      calls: [],
      tools: [],
      logs: [],
      phases: [],
      agents: []
    }
  } finally {
    options.signal.removeEventListener("abort", stop)
    local.abort()
  }
  options.onOutcome(outcome)
  await Promise.allSettled([...inflight])

  const sourceRefs = [...sources.values()]
  const agentError = (error: WorkflowError): WorkflowError => {
    const note = scriptRecoveryNote(outcome.tools)
    if (note === undefined) return error
    return {
      ...error,
      message: `${error.message}\n${note}`,
      retryable: false,
      recovery: error.retryable ? NO_RECOVERY : error.recovery
    }
  }
  if (needsAttention !== undefined) {
    return {
      status: "needs_attention",
      value: outcome.status === SCRIPT_OUTCOME_STATUS.completed ? outcome.value : null,
      error: {
        ...agentError(needsAttention),
        preview: { kind: WORKFLOW_PREVIEW.line, text: attentionPreview(tally) }
      },
      sourceRefs
    }
  }
  if (outcome.status === SCRIPT_OUTCOME_STATUS.completed) {
    const note = [scriptChangeNote(outcome.tools), renderScriptDeliverables(outcome.deliverables)]
      .filter((part) => part !== undefined)
      .join("\n\n")
    return {
      status: "succeeded",
      value: outcome.value,
      error: null,
      sourceRefs,
      ...(note === "" ? {} : { changeNote: note })
    }
  }
  const error =
    outcome.error.code === WORKFLOW_ERROR_CODE.agent_failed && lastAgentError !== undefined
      ? agentError(lastAgentError)
      : outcomeError(outcome)
  return {
    status:
      error.code === WORKFLOW_ERROR_CODE.cancelled
        ? WORKFLOW_STATUS.cancelled
        : WORKFLOW_STATUS.failed,
    value: null,
    error,
    sourceRefs
  }
}
