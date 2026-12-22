import { CONTENT_BLOCK_TYPE, ToolExecutionError } from "@arden-hq/loop"
import type { ChatImageInput } from "@arden-hq/protocol/chat"
import { isImageMediaType } from "@arden-hq/std/message-vocabulary"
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
  formatChildDeliverables,
  type ScriptAgentChildAttemptEvent,
  type ScriptAgentObserver,
  type ScriptAgentRequest,
  type ScriptHost
} from "./runtime/contract.js"
import { AGENT_REUSE, NESTED_RETRY } from "../persistence/sqlite/script-store.js"
import { DEFAULT_MAX_AGENTS, executeScript, type ScriptOptions } from "./runtime/script-runtime.js"
import { buildScriptExecution, codeModeCapabilitiesFor } from "./execution-options.js"
import type { RootRunBudget } from "./root-budget.js"
import type { CodeModeReplPool } from "./runtime/code-mode-repl.js"
import { decodeReplVariables, lostVariablesNote } from "./runtime/repl-variables.js"
import type { SessionScratchStore } from "./runtime/session-scratch.js"
import { ScriptSuspended } from "./runtime/script-durable.js"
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
  flushStateLedgerOnOutcome,
  loadSavedScriptDetail,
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
  readonly repls?: { readonly pool: CodeModeReplPool; readonly idleTtlMs: number }
  readonly rootBudget?: RootRunBudget | undefined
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
      if (
        decision.childSessionId !== undefined &&
        decision.childRunId !== undefined &&
        options.host.restoreChildDeliverables !== undefined
      ) {
        const restored = await options.host.restoreChildDeliverables(
          { sessionId: decision.childSessionId, runId: decision.childRunId },
          runtimeObserver
        )
        if (typeof decision.value === "string" && restored.length > 0) {
          return formatChildDeliverables(decision.value, restored)
        }
      }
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
      ...(runtimeObserver.includeDeliverables === undefined
        ? {}
        : { includeDeliverables: runtimeObserver.includeDeliverables }),
      recordChildAttempt: async (event) => {
        lastEvent = event
        await runtimeObserver.recordChildAttempt(event)
        if (
          event.status === CHILD_ATTEMPT.queued ||
          event.status === CHILD_ATTEMPT.running ||
          !("child" in event)
        )
          return
        if (event.child.sessionId !== undefined) {
          void options.repls?.pool.release(event.child.sessionId)
        }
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

  const collectedImages: Array<ChatImageInput> = []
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
        messages: [],
        onResult: (result) => {
          if (result.model_content === undefined) return
          for (const block of result.model_content) {
            if (
              block.type === CONTENT_BLOCK_TYPE.image &&
              collectedImages.length < 4 &&
              isImageMediaType(block.media_type)
            ) {
              collectedImages.push({ mediaType: block.media_type, data: block.data })
            }
          }
        }
      })
    }

  const onProgress = (progress: ScriptProgress): void =>
    options.onProgress(sortedProgress(progress))
  let outcome: ScriptOutcome
  let loadedSaved: SavedScriptDetail | undefined
  const leaveBudget = options.rootBudget?.enter()
  try {
    if (options.adopted !== undefined) {
      outcome = await options.adopted.adopt({ agent, signal: local.signal, onProgress })
    } else {
      const capabilities = codeModeCapabilitiesFor({ readOnly: options.host.readOnly === true })
      const savedStore = capabilities.allowSavedScripts ? options.savedScripts : undefined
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
      const scriptRef = scriptReference(origin)
      const maxAgents = options.definition?.maxAgents ?? DEFAULT_MAX_AGENTS
      const durableRecord =
        options.durable === undefined ||
        options.sessionId === undefined ||
        !capabilities.allowDurableWait
          ? undefined
          : { ref: scriptRef, sessionId: options.sessionId, origin }
      const segment =
        options.durable === undefined || durableRecord === undefined
          ? undefined
          : await Effect.runPromise(options.durable.durability.segment(durableRecord))
      const durableConfig =
        options.durable === undefined || durableRecord === undefined || segment === undefined
          ? undefined
          : { ...options.durable, record: durableRecord, segment: segment.segment }
      const built = await buildScriptExecution({
        code: loadedSaved !== undefined ? loadedSaved.code : (options.definition?.code ?? ""),
        args: segment?.input ?? options.definition?.args ?? {},
        parentToolCallId: origin.originToolCallId,
        signal: local.signal,
        maxAgents,
        executionProfileHash: options.profileHash,
        ...(options.definition?.startedAtMs === undefined
          ? {}
          : { startedAtMs: options.definition.startedAtMs }),
        sessionId: options.sessionId,
        scriptRef,
        origin,
        capabilities,
        rootBudget: options.rootBudget,
        durability: options.durable?.durability,
        journal,
        clock: options.durable?.clock,
        loadedSaved,
        savedScripts: savedStore,
        spaceScope,
        scratch: options.scratch,
        rlm: options.host.rlm,
        segment: segment?.segment ?? 0,
        changesState: options.host.changesState,
        describe: options.host.describe,
        search: options.host.search,
        list: options.host.list,
        sdk: options.host.sdk,
        concurrencyGroup: options.host.concurrencyGroup,
        onProgress,
        makeTool,
        agent
      })
      const durableHost =
        durableConfig === undefined
          ? undefined
          : makeDurableHost({
              ...durableConfig,
              journal,
              origin,
              signal: local.signal,
              ...(built.stateLedger === undefined
                ? {}
                : { savedWrites: built.stateLedger.pendingWrites }),
              beforeSuspend: () => Promise.resolve()
            })
      const variables =
        loadedSaved !== undefined ||
        options.durable === undefined ||
        options.sessionId === undefined
          ? undefined
          : await Effect.runPromise(
              options.durable.durability.variables({
                ref: scriptRef,
                sessionId: options.sessionId,
                origin
              })
            )
      const repl =
        variables === undefined || options.sessionId === undefined
          ? undefined
          : await options.repls?.pool.replay({
              idleTtlMs: options.repls.idleTtlMs,
              sessionId: options.sessionId,
              signal: local.signal,
              variables: decodeReplVariables(variables)
            })
      const rawOutcome = await executeScript({
        ...built.options,
        ...(loadedSaved === undefined ? { replTransform: true } : {}),
        ...(repl === undefined ? {} : { repl }),
        ...(durableHost === undefined ? {} : { durable: durableHost })
      })
      const flushed =
        built.stateLedger === undefined
          ? rawOutcome
          : await flushStateLedgerOnOutcome(rawOutcome, built.stateLedger)
      outcome =
        flushed.status === SCRIPT_OUTCOME_STATUS.completed && collectedImages.length > 0
          ? { ...flushed, images: [...collectedImages] }
          : flushed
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
    leaveBudget?.()
    options.signal.removeEventListener("abort", stop)
    local.abort()
  }
  options.onOutcome(outcome)
  await Promise.allSettled([...inflight])

  const sourceRefs = [...sources.values()]
  const lost = lostVariablesNote(outcome.repl_lost ?? [])
  const withLost = (error: WorkflowError): WorkflowError =>
    lost === undefined ? error : { ...error, message: `${error.message}\n${lost}` }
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
        ...withLost(agentError(needsAttention)),
        preview: { kind: WORKFLOW_PREVIEW.line, text: attentionPreview(tally) }
      },
      sourceRefs
    }
  }
  if (outcome.status === SCRIPT_OUTCOME_STATUS.completed) {
    const note = [
      scriptChangeNote(outcome.tools),
      renderScriptDeliverables(outcome.deliverables),
      lost
    ]
      .filter((part) => part !== undefined)
      .join("\n\n")
    return {
      status: "succeeded",
      value: outcome.value,
      error: null,
      sourceRefs,
      ...(outcome.images === undefined || outcome.images.length === 0
        ? {}
        : { images: outcome.images }),
      ...(note === "" ? {} : { changeNote: note })
    }
  }
  const error = withLost(
    outcome.error.code === WORKFLOW_ERROR_CODE.agent_failed && lastAgentError !== undefined
      ? agentError(lastAgentError)
      : outcomeError(outcome)
  )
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
