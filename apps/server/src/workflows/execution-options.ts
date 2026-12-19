import { Effect, type Schema } from "effect"
import type { ScriptDurability } from "../persistence/scripts/durable.js"
import type { ScriptJournal, ScriptOrigin } from "../persistence/scripts/journal.js"
import type { SavedScriptDetail, SavedScriptStore } from "../persistence/scripts/saved-store.js"
import { currentMillis, type WallClock } from "../runtime/clock.js"
import type { RootRunBudget } from "./root-budget.js"
import {
  codeModeCapabilitiesFor,
  type CodeModeCapabilities,
  type ScriptAgentObserver,
  type ScriptAgentRequest,
  type ScriptRlmHost
} from "./runtime/contract.js"
import type { ScriptOptions } from "./runtime/script-runtime.js"
import { scriptSegmentPrefix } from "./runtime/script-durable.js"
import {
  journaledDecisions,
  makeDeciderLedger,
  type DeciderLedger,
  type ScriptDecision
} from "./runtime/script-rlm.js"
import type { SessionScratchStore } from "./runtime/session-scratch.js"
import {
  allowedToolFilter,
  createRunStateLedger,
  createSharedLaunchBudget,
  guardAgentCaller,
  makeSubScriptRunner,
  type RunStateLedger
} from "./saved-script-exec.js"

export interface CommonScriptExecutionInput {
  readonly code: string
  readonly preparedCode?: string | undefined
  readonly args: Readonly<Record<string, Schema.Json>>
  readonly parentToolCallId: string
  readonly callIdPrefix?: string | undefined
  readonly signal: AbortSignal
  readonly maxAgents: number
  readonly executionProfileHash: string
  readonly startedAtMs?: number | undefined
  readonly sessionId?: string | undefined
  readonly scriptRef: string
  readonly origin: ScriptOrigin
  readonly capabilities: CodeModeCapabilities
  readonly rootBudget?: RootRunBudget | undefined
  readonly durability?: ScriptDurability["Service"] | undefined
  readonly journal?: ScriptJournal["Service"] | undefined
  readonly clock?: WallClock | undefined
  readonly loadedSaved?: SavedScriptDetail | undefined
  readonly savedScripts?: SavedScriptStore["Service"] | undefined
  readonly spaceScope: { readonly spaceId: string | null }
  readonly scratch?: SessionScratchStore | undefined
  readonly rlm?: ScriptRlmHost | undefined
  readonly durable?: ScriptOptions["durable"]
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
  readonly agent: (
    request: ScriptAgentRequest,
    observer: ScriptAgentObserver
  ) => Promise<Schema.Json>
}

export interface BuiltScriptExecution {
  readonly options: ScriptOptions
  readonly stateLedger: RunStateLedger | undefined
  readonly decider: DeciderLedger
}

const mergeDecisions = (
  legacy: ReadonlyArray<ScriptDecision>,
  stored: ReadonlyArray<ScriptDecision>
): ReadonlyArray<ScriptDecision> => {
  const merged = new Map<string, Schema.Json>()
  for (const decision of legacy) merged.set(decision.key, decision.value)
  for (const decision of stored) merged.set(decision.key, decision.value)
  return [...merged.entries()].map(([key, value]) => ({ key, value }))
}

export const buildScriptExecution = async (
  input: CommonScriptExecutionInput
): Promise<BuiltScriptExecution> => {
  const topAllowed =
    input.loadedSaved === undefined
      ? undefined
      : allowedToolFilter(input.loadedSaved.allowedTools, undefined)
  const topCallStack: ReadonlyArray<string> =
    input.loadedSaved === undefined ? [] : [input.loadedSaved.slug]
  const topOwnerLabel =
    input.loadedSaved === undefined ? undefined : `script "${input.loadedSaved.slug}"`

  const localLaunchBudget = createSharedLaunchBudget(input.maxAgents)
  const rootBudget = input.rootBudget
  const sharedLaunchBudget =
    rootBudget === undefined
      ? localLaunchBudget
      : {
          reserve: () => {
            if (localLaunchBudget.spent() >= input.maxAgents) {
              return localLaunchBudget.reserve()
            }
            rootBudget.launches.reserve()
            return localLaunchBudget.reserve()
          },
          spent: () => localLaunchBudget.spent()
        }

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
  const [priorExecutions, persistedDecisions] = await Promise.all([
    input.journal === undefined
      ? Promise.resolve([])
      : Effect.runPromise(input.journal.executions(input.origin), { signal: input.signal }).catch(
          () => []
        ),
    decisionOwner === undefined || decisionDurability === undefined
      ? Promise.resolve([])
      : Effect.runPromise(decisionDurability.decisions(decisionOwner), {
          signal: input.signal
        })
  ])
  const settled = mergeDecisions(journaledDecisions(priorExecutions), persistedDecisions)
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
  const decider = makeDeciderLedger({
    ...(input.callIdPrefix === undefined ? {} : { namespace: input.callIdPrefix }),
    settled,
    ...(rootBudget === undefined ? {} : { budget: rootBudget.decider }),
    ...(persistDecision === undefined ? {} : { onPersist: persistDecision })
  })

  const savedStore = input.capabilities.allowSavedScripts ? input.savedScripts : undefined
  const subCallPrefix =
    input.callIdPrefix ?? (segment === 0 ? undefined : scriptSegmentPrefix(segment))
  const stateLedger =
    savedStore === undefined
      ? undefined
      : createRunStateLedger(
          savedStore,
          input.signal,
          durability !== undefined && input.capabilities.allowDurableWait && sessionId !== undefined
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
    ...(input.callIdPrefix === undefined ? {} : { callIdPrefix: input.callIdPrefix }),
    signal: input.signal,
    maxAgents: input.maxAgents,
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
    omitDecisionSnapshots: persistDecision !== undefined,
    ...(input.durable === undefined ? {} : { durable: input.durable }),
    tool: input.makeTool(topAllowed, topOwnerLabel),
    agent: guardAgentCaller(topAllowed, topOwnerLabel, input.agent),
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
            maxAgents: input.maxAgents,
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
            makeTool: input.makeTool,
            agent: input.agent
          })
        })
  }

  return { options, stateLedger, decider }
}

export { codeModeCapabilitiesFor }
