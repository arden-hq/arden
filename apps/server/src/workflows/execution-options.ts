import { PauseRequested, ToolExecutionError } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import type { ScriptDurability } from "../persistence/scripts/durable.js"
import type { ScriptOrigin } from "../persistence/scripts/journal.js"
import type { SavedScriptDetail, SavedScriptStore } from "../persistence/scripts/saved-store.js"
import { DEFAULT_MAX_AGENTS } from "../persistence/scripts/store.js"
import { scriptAgentKey } from "../persistence/workflows/script-identity.js"
import { currentMillis, type WallClock } from "../runtime/clock.js"
import { occurrenceCounter, workflowHash } from "./identity.js"
import type { RootRunBudget } from "./root-budget.js"
import type {
  CodeModeCapabilities,
  ScriptAgentObserver,
  ScriptAgentRequest
} from "./runtime/contract.js"
import { createSharedLaunchBudget, type ScriptOptions } from "./runtime/script-runtime.js"
import { scriptSegmentPrefix } from "./runtime/script-durable.js"
import { makeSubcallLedger, type ScriptDecision } from "./runtime/script-rlm.js"
import type { SessionScratchStore } from "./runtime/session-scratch.js"
import {
  allowedToolFilter,
  createRunStateLedger,
  guardAgentCaller,
  makeSubScriptRunner,
  type RunStateLedger
} from "./saved-script-exec.js"

interface ScriptExecutionInput {
  readonly code: string
  readonly preparedCode?: string | undefined
  readonly args: Readonly<Record<string, Schema.Json>>
  readonly parentToolCallId: string
  readonly signal: AbortSignal
  readonly maxAgents: number | undefined
  readonly executionProfileHash: string
  readonly startedAtMs?: number | undefined
  readonly sessionId?: string | undefined
  readonly scriptRef: string
  readonly origin: ScriptOrigin
  readonly capabilities: CodeModeCapabilities
  readonly rootBudget?: RootRunBudget | undefined
  readonly durability?: ScriptDurability["Service"] | undefined
  readonly clock?: WallClock | undefined
  readonly loadedSaved?: SavedScriptDetail | undefined
  readonly savedScripts?: SavedScriptStore["Service"] | undefined
  readonly spaceScope: { readonly spaceId: string | null }
  readonly scratch?: SessionScratchStore | undefined
  readonly rlm?: ScriptOptions["rlm"]
  readonly segment?: number | undefined
  readonly changesState?: ScriptOptions["changesState"]
  readonly describe?: ScriptOptions["describe"]
  readonly search?: ScriptOptions["search"]
  readonly list?: ScriptOptions["list"]
  readonly sdk?: ScriptOptions["sdk"]
  readonly concurrencyGroup?: ScriptOptions["concurrencyGroup"]
  readonly onProgress?: ScriptOptions["onProgress"]
  readonly makeTool: (
    allowed: ReadonlySet<string> | undefined,
    ownerLabel: string | undefined
  ) => ScriptOptions["tool"]
  readonly agent: ScriptOptions["agent"]
}

export class SettledAgentFailure extends ToolExecutionError {}

const AgentFailure = Schema.Struct({
  message: Schema.String,
  retryable: Schema.Boolean,
  spent: Schema.Natural
})

export interface BuiltScriptExecution {
  readonly options: ScriptOptions
  readonly stateLedger: RunStateLedger | undefined
  readonly waitDecisions: Map<string, Schema.Json>
}

export const buildScriptExecution = async (
  input: ScriptExecutionInput
): Promise<BuiltScriptExecution> => {
  const topAllowed =
    input.loadedSaved === undefined
      ? undefined
      : allowedToolFilter(input.loadedSaved.allowedTools, undefined)
  const topCallStack: ReadonlyArray<string> =
    input.loadedSaved === undefined ? [] : [input.loadedSaved.slug]
  const topOwnerLabel =
    input.loadedSaved === undefined ? undefined : `script "${input.loadedSaved.slug}"`

  const rootBudget = input.rootBudget

  const durability = input.capabilities.allowDurableWait ? input.durability : undefined
  const decisionDurability = input.capabilities.allowDecisionPersistence
    ? input.durability
    : undefined
  const sessionId = input.sessionId
  const segment = input.segment ?? 0
  const decisionOwner =
    decisionDurability !== undefined && sessionId !== undefined
      ? { ref: input.scriptRef, sessionId, origin: input.origin, segment }
      : undefined
  const settled =
    decisionOwner === undefined || decisionDurability === undefined
      ? []
      : await Effect.runPromise(decisionDurability.decisions(decisionOwner), {
          signal: input.signal
        })
  const persistDecision =
    decisionOwner === undefined || decisionDurability === undefined
      ? undefined
      : async (decision: ScriptDecision) => {
          await Effect.runPromise(
            decisionDurability.recordDecision({
              ...decisionOwner,
              key: decision.key,
              value: decision.value,
              now: input.clock?.now() ?? currentMillis()
            })
          )
        }
  const observations = new Map<string, number>()
  const failures = new Map<string, typeof AgentFailure.Type>()
  const failedTools = new Set<string>()
  const waitDecisions = new Map<string, Schema.Json>()
  const decisions: ScriptDecision[] = []
  for (const decision of settled) {
    if (decision.key.startsWith("budget:") && typeof decision.value === "number")
      observations.set(decision.key, decision.value)
    else if (decision.key.startsWith("failed-agent:"))
      failures.set(decision.key, Schema.decodeUnknownSync(AgentFailure)(decision.value))
    else if (decision.key.startsWith("failed-tool:")) failedTools.add(decision.key)
    else decisions.push(decision)
  }
  const decider = makeSubcallLedger({
    settled: decisions,
    waitDecisions: durability === undefined ? undefined : waitDecisions,
    ...(rootBudget === undefined ? {} : { budget: rootBudget.decider }),
    ...(persistDecision === undefined ? {} : { onPersist: persistDecision })
  })

  let maxAgents = input.capabilities.allowSpawnAgent ? (input.maxAgents ?? DEFAULT_MAX_AGENTS) : 0
  if (input.capabilities.allowSpawnAgent && rootBudget !== undefined) {
    const key = "budget:total"
    const saved = observations.get(key)
    maxAgents = saved ?? Math.min(maxAgents, await rootBudget.remaining(input.maxAgents))
    if (saved === undefined) await persistDecision?.({ key, value: maxAgents })
  }
  const sharedLaunchBudget = createSharedLaunchBudget(maxAgents)
  const singleflight = new Map<string, Promise<Schema.Json>>()
  const refresh = async () => {
    if (rootBudget !== undefined)
      sharedLaunchBudget.observe(maxAgents - (await rootBudget.remaining()))
  }
  const runAgent = async (
    key: string,
    request: ScriptAgentRequest,
    observer: ScriptAgentObserver
  ) => {
    let value: Schema.Json
    try {
      value = await input.agent(request, observer)
    } catch (cause) {
      if (!request.signal.aborted) await refresh().catch(() => undefined)
      singleflight.delete(key)
      throw cause
    }
    const observed = observations.get(key)
    if (observed !== undefined) sharedLaunchBudget.observe(observed)
    else {
      await refresh()
      await persistDecision?.({ key, value: sharedLaunchBudget.spent() })
    }
    return value
  }
  const occurrenceOf = occurrenceCounter()
  const agent: ScriptOptions["agent"] = async (request, observer) => {
    const key = `budget:${scriptAgentKey(request.logicalKey, request.specificationHash)}`
    const call = `failed-agent:${occurrenceOf(key)}:${key}`
    const saved = failures.get(call)
    if (saved !== undefined) {
      sharedLaunchBudget.observe(saved.spent)
      throw new ToolExecutionError(saved.message, { retryable: saved.retryable })
    }
    let result = singleflight.get(key)
    if (result === undefined) {
      result = runAgent(key, request, observer)
      singleflight.set(key, result)
    }
    try {
      return await result
    } catch (cause) {
      if (cause instanceof SettledAgentFailure && durability !== undefined)
        waitDecisions.set(call, {
          message: cause.message,
          retryable: cause.retryable === true,
          spent: sharedLaunchBudget.spent()
        })
      throw cause
    }
  }

  const saveFailures = async (signal: AbortSignal) => {
    for (const [key, value] of waitDecisions) {
      signal.throwIfAborted()
      await persistDecision?.({ key, value })
      waitDecisions.delete(key)
    }
    signal.throwIfAborted()
  }

  const makeTool: ScriptExecutionInput["makeTool"] = (allowed, owner) => {
    const tool = input.makeTool(allowed, owner)
    if (durability === undefined) return tool
    return async (request) => {
      if (waitDecisions.size > 0 && input.changesState?.(request.name))
        await saveFailures(request.signal)
      const key = `failed-tool:${workflowHash(request.toolCallId)}`
      return tool({
        ...request,
        replayFailure: failedTools.has(key),
        onSettled: (facts, failed) => {
          if (failed && !failedTools.has(key)) waitDecisions.set(key, true)
          request.onSettled(facts, failed)
        }
      }).catch(async (cause: unknown) => {
        if (cause instanceof PauseRequested) await saveFailures(input.signal)
        throw cause
      })
    }
  }

  const savedStore = input.capabilities.allowSavedScripts ? input.savedScripts : undefined
  const subCallPrefix = segment === 0 ? undefined : scriptSegmentPrefix(segment)
  const stateLedger =
    savedStore === undefined
      ? undefined
      : createRunStateLedger(
          savedStore,
          input.signal,
          durability !== undefined && sessionId !== undefined
            ? (slug) =>
                Effect.runPromise(
                  durability.savedStateSnapshot({
                    ref: input.scriptRef,
                    sessionId,
                    origin: input.origin,
                    segment,
                    now: input.clock?.now() ?? currentMillis(),
                    slug
                  }),
                  { signal: input.signal }
                )
            : undefined
        )

  const options: ScriptOptions = {
    code: input.code,
    ...(input.preparedCode === undefined ? {} : { preparedCode: input.preparedCode }),
    args: input.args,
    parentToolCallId: input.parentToolCallId,
    signal: input.signal,
    maxAgents,
    sharedLaunchBudget,
    executionProfileHash: input.executionProfileHash,
    ...(input.startedAtMs === undefined ? {} : { startedAtMs: input.startedAtMs }),
    ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
    ...(input.changesState === undefined ? {} : { changesState: input.changesState }),
    ...(input.describe === undefined ? {} : { describe: input.describe }),
    ...(input.search === undefined ? {} : { search: input.search }),
    ...(input.list === undefined ? {} : { list: input.list }),
    ...(input.sdk === undefined ? {} : { sdk: input.sdk }),
    ...(input.concurrencyGroup === undefined ? {} : { concurrencyGroup: input.concurrencyGroup }),
    ...(input.rlm === undefined ? {} : { rlm: input.rlm }),
    decider,
    tool: makeTool(topAllowed, topOwnerLabel),
    agent: guardAgentCaller(topAllowed, topOwnerLabel, agent),
    ...(input.loadedSaved !== undefined && stateLedger !== undefined
      ? { state: stateLedger.bridgeFor(input.loadedSaved.slug) }
      : {}),
    ...(input.capabilities.allowScratch &&
    input.loadedSaved === undefined &&
    input.scratch !== undefined &&
    input.sessionId !== undefined
      ? { scratch: input.scratch.forSession(input.sessionId) }
      : {}),
    ...(savedStore === undefined || stateLedger === undefined
      ? {}
      : {
          subScript: makeSubScriptRunner({
            savedScripts: savedStore,
            callStack: topCallStack,
            parentAllowed: topAllowed,
            depth: 0,
            parentToolCallId: input.parentToolCallId,
            ...(subCallPrefix === undefined ? {} : { callIdPrefix: subCallPrefix }),
            spaceScope: input.spaceScope,
            stateLedger,
            sharedLaunchBudget,
            maxAgents,
            executionProfileHash: input.executionProfileHash,
            ...(input.startedAtMs === undefined ? {} : { startedAtMs: input.startedAtMs }),
            ...(input.changesState === undefined ? {} : { changesState: input.changesState }),
            ...(input.describe === undefined ? {} : { describe: input.describe }),
            ...(input.search === undefined ? {} : { search: input.search }),
            ...(input.list === undefined ? {} : { list: input.list }),
            ...(input.sdk === undefined ? {} : { sdk: input.sdk }),
            ...(input.concurrencyGroup === undefined
              ? {}
              : { concurrencyGroup: input.concurrencyGroup }),
            ...(input.rlm === undefined ? {} : { rlm: input.rlm }),
            decider,
            makeTool,
            agent
          })
        })
  }

  return { options, stateLedger, waitDecisions }
}
