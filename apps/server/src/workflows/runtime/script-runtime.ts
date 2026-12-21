import { PauseRequested, ToolExecutionError } from "@arden-hq/loop"
import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { errorMessage } from "@arden-hq/std/errors"
import { after, type Timer } from "@arden-hq/std/timer"
import { Schema } from "effect"
import { CODE_MODE_TOOL, NESTED_CALL_MARKERS } from "../../persistence/tools/tool-roles.js"
import type { ScriptStateOp } from "../../persistence/scripts/saved-store.js"
import { scriptAgentKey } from "../../persistence/workflows/script-identity.js"
import { currentMillis } from "../../runtime/clock.js"
import { workflowNodeIds } from "../identity.js"
import { replResetReasonFor, type CodeModeReplLease } from "./code-mode-repl.js"
import {
  CODE_MODE_RUNTIME_NAME,
  executeCodeMode,
  isOutOfMemoryError,
  prepareQuickJsAsyncBody,
  readableRuntimeError,
  type CodeModeOptions,
  type CodeModeOutcome
} from "./code-mode-runtime.js"
import { transformReplCell } from "./repl-transform.js"
import {
  makeAbortableReadWriteLock,
  makeAbortableSemaphore,
  type AbortableReadWriteLock
} from "./concurrency.js"
import {
  RequiredAgentTools,
  type NestedCallFacts,
  type ScriptAgentContextRef,
  type ScriptAgentObserver,
  type ScriptAgentRequest,
  type ScriptAgentSpecification,
  type ScriptRlmHost
} from "./contract.js"
import { createLogCollector } from "./log-collector.js"
import {
  PREVIEW_CHARS,
  SCRIPT_PROGRESS_STATUS,
  isJsonObject,
  nestedCallIds,
  resultPreview,
  trimmedArgs,
  type ScriptProgressTool
} from "./nested-trace.js"
import {
  BOUNDED_CONTROL_RPCS,
  CONTROL_RPCS,
  MAX_PARALLEL_ITEMS,
  SCRIPT_RPC_AGENT,
  SCRIPT_RPC_BLOB,
  SCRIPT_RPC_BUDGET,
  SCRIPT_RPC_CONTEXT,
  SCRIPT_RPC_CONTINUE,
  SCRIPT_RPC_DECIDE,
  SCRIPT_RPC_DELIVER,
  SCRIPT_RPC_LLM,
  SCRIPT_RPC_DESCRIBE,
  SCRIPT_RPC_LIST,
  SCRIPT_RPC_LOG,
  SCRIPT_RPC_NOW,
  SCRIPT_RPC_PHASE,
  SCRIPT_RPC_SCRATCH,
  SCRIPT_RPC_SEARCH,
  SCRIPT_RPC_STATE,
  SCRIPT_RPC_SUBSCRIPT,
  SCRIPT_RPC_TOOL,
  SCRIPT_RPC_WAIT,
  buildScript
} from "./script-harness.js"
import {
  SCRIPT_ENVELOPE_STATUS,
  SCRIPT_OUTCOME_STATUS,
  isScriptEnvelope,
  withScriptEffects,
  type ScriptError,
  type ScriptOutcome,
  type ScriptProgress,
  type ScriptProgressAgent
} from "./script-outcome.js"
import { makeSubcallLedger, makeScriptRlm, type SubcallLedger } from "./script-rlm.js"
import { makeScriptContext } from "./script-context.js"
import { dispatchScratchRpc, type ScriptScratchBridge } from "./session-scratch.js"
import {
  makeDurableRpc,
  ScriptSuspended,
  scriptSegmentPrefix,
  type ScriptDurableHost
} from "./script-durable.js"

export const DEFAULT_MAX_AGENTS = 100
const MAX_TOOL_CALLS = 1_000
const MAX_CONTROL_CALLS = 20_000
const MAX_TOOL_CONCURRENCY = 4
const SCRIPT_TIMEOUT_MS = 30 * 60 * 1_000
const SCRIPT_OUTPUT_BYTES = 8 * 1_024 * 1_024

const MAX_STATE_KEYS = 2_000
const MAX_STATE_KEY_LENGTH = 256
const MAX_STATE_VALUE_BYTES = 512 * 1_024

export class ScriptLaunchBudgetError extends Error {}

export interface ScriptOptions {
  readonly code: string
  readonly preparedCode?: string | undefined
  readonly args: Readonly<Record<string, Schema.Json>>
  readonly parentToolCallId: string
  readonly callIdPrefix?: string | undefined
  readonly signal: AbortSignal
  readonly maxAgents?: number
  readonly sharedLaunchBudget?:
    | {
        readonly reserve: () => number
        readonly spent: () => number
      }
    | undefined
  readonly executionProfileHash: string
  readonly startedAtMs?: number | undefined
  readonly timeoutMs?: number
  readonly deadlineMs?: number | undefined
  readonly maxSyncSliceMs?: number
  readonly maxTotalCpuMs?: number
  readonly maxToolCalls?: number
  readonly maxOutputBytes?: number
  readonly agent: (
    request: ScriptAgentRequest,
    observer: ScriptAgentObserver
  ) => Promise<Schema.Json>
  readonly tool: (request: {
    readonly onResolved: (toolCallId: string) => void
    readonly onSettled: (facts: NestedCallFacts) => void
    readonly parentToolCallId: string
    readonly toolCallId: string
    readonly name: string
    readonly args: Readonly<Record<string, Schema.Json>>
    readonly phase?: string
    readonly signal: AbortSignal
  }) => Promise<Schema.Json>
  readonly changesState?: (name: string) => boolean
  readonly describe?: (name: string) => Promise<Schema.Json | undefined> | Schema.Json | undefined
  readonly search?: (
    query: string,
    limit?: number
  ) => Promise<ReadonlyArray<Schema.Json>> | ReadonlyArray<Schema.Json>
  readonly list?: (
    namespace?: string
  ) => Promise<ReadonlyArray<Schema.Json>> | ReadonlyArray<Schema.Json>
  readonly sdk?: () => Promise<Schema.Json> | Schema.Json
  readonly scratch?: ScriptScratchBridge | undefined
  readonly durable?: ScriptDurableHost | undefined
  readonly concurrencyGroup?: ((name: string) => string | null) | undefined
  readonly onProgress?: (progress: ScriptProgress) => void
  readonly repl?: CodeModeReplLease | undefined
  readonly replTransform?: boolean | undefined
  readonly rlm?: ScriptRlmHost | undefined
  readonly decider?: SubcallLedger | undefined
  readonly state?:
    | {
        readonly load: () => Promise<Readonly<Record<string, Schema.Json>>>
        readonly commit: (ops: ReadonlyArray<ScriptStateOp>) => Promise<void>
      }
    | undefined
  readonly subScript?:
    | ((request: {
        readonly ref: string
        readonly args: Readonly<Record<string, Schema.Json>>
        readonly signal: AbortSignal
        readonly deadlineMs: number
      }) => Promise<ScriptOutcome>)
    | undefined
}

const optionalBoundedText = (
  value: Schema.Json | undefined,
  label: string,
  maxLength: number
): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`)
  const normalized = value.trim()
  if (normalized.length === 0) throw new TypeError(`${label} must not be empty`)
  if (normalized.length > maxLength) {
    throw new TypeError(`${label} must be at most ${maxLength} characters`)
  }
  return normalized
}

const toolFailure = (message: string, preview?: string, toolCalls?: number) =>
  ({
    kind: "script_tool_result",
    status: "failed",
    message,
    ...(preview === undefined ? {} : { preview }),
    ...(toolCalls === undefined ? {} : { toolCalls })
  }) as const

const SCRIPT_FAILURES: Readonly<
  Record<
    Extract<CodeModeOutcome, { readonly status: "failed" }>["reason"],
    { readonly code: ScriptError["code"]; readonly retryable: boolean }
  >
> = {
  cancelled: { code: "cancelled", retryable: false },
  timed_out: { code: "timed_out", retryable: true },
  cpu_limit: { code: "timed_out", retryable: false },
  limit_exceeded: { code: "budget_exhausted", retryable: false },
  runtime: { code: "internal", retryable: true }
}
const scriptFailure = (reason: keyof typeof SCRIPT_FAILURES) => SCRIPT_FAILURES[reason]

export const executeScript = async (options: ScriptOptions): Promise<ScriptOutcome> => {
  const repl = options.repl
  const resetField = repl?.resetReason === undefined ? {} : { repl_reset: repl.resetReason }
  let replKeep = true
  let replNextReset: string | undefined
  try {
    const prepared =
      options.preparedCode !== undefined
        ? ({ ok: true, code: options.preparedCode } as const)
        : await prepareQuickJsAsyncBody(options.code)
    if (!prepared.ok)
      return {
        status: SCRIPT_OUTCOME_STATUS.failed,
        error: { code: "coordinator_failed", message: prepared.message, retryable: false },
        calls: [],
        tools: [],
        logs: [],
        phases: [],
        agents: [],
        ...resetField
      }
    const scratch = options.scratch
    let stagedScratch: ReturnType<ScriptScratchBridge["beginRun"]> | undefined
    const maxAgents = options.maxAgents ?? DEFAULT_MAX_AGENTS
    const maxToolCalls = options.maxToolCalls ?? MAX_TOOL_CALLS
    const configuredTimeoutMs = options.timeoutMs ?? SCRIPT_TIMEOUT_MS
    const clockStartMs = performance.now()
    const timeoutMs =
      options.deadlineMs === undefined
        ? configuredTimeoutMs
        : Math.max(0, Math.min(configuredTimeoutMs, Math.round(options.deadlineMs - clockStartMs)))
    const deadlineMs = clockStartMs + timeoutMs
    const argsJson = JSON.stringify(options.args)
    const logCollector = createLogCollector()
    let localLaunches = 0
    let agentCount = 0
    const segment = options.durable?.segment ?? 0
    const callPrefix = `${scriptSegmentPrefix(segment)}${options.callIdPrefix ?? ""}`
    const nodeIdentity = workflowNodeIds(options.executionProfileHash, callPrefix)
    const spentLaunches = (): number =>
      options.sharedLaunchBudget === undefined ? localLaunches : options.sharedLaunchBudget.spent()
    const reserveLaunch = (): number => {
      if (options.sharedLaunchBudget !== undefined) {
        return options.sharedLaunchBudget.reserve()
      }
      if (localLaunches >= maxAgents) {
        throw new ScriptLaunchBudgetError("script child-launch budget exhausted")
      }
      return ++localLaunches
    }
    const progressAgents = new Map<number, ScriptProgressAgent>()
    const progressTools = new Map<string, ScriptProgressTool>()
    const progressPhases: string[] = []
    const phaseEntries = new Map<string, { readonly id: string; readonly title: string }>()
    const registerPhase = (id: string, title: string): void => {
      if (phaseEntries.has(id)) return
      phaseEntries.set(id, { id, title })
      progressPhases.push(title)
    }
    const unreported = new Set<string>()
    const emitProgress = (): void => {
      const tools = [...progressTools.values()].map((tool) => {
        if (unreported.has(tool.tool_call_id)) return tool
        const { source_refs: _sources, change_evidence: _changes, ...entry } = tool
        return entry
      })
      unreported.clear()
      options.onProgress?.({
        phase_entries: [...phaseEntries.values()],
        phases: [...progressPhases],
        agents: [...progressAgents.values()],
        tools,
        decisions: [],
        decisionCount: deciderLedger.count()
      })
    }
    const deciderLedger = options.decider ?? makeSubcallLedger()
    const rlm = makeScriptRlm({
      host: options.rlm,
      parentToolCallId: options.parentToolCallId,
      ledger: deciderLedger,
      onChange: () => emitProgress()
    })
    let contextSeq = 0
    let contextCalls = 0
    const durableHost = options.durable
    const contextCall = makeScriptContext(
      options.rlm,
      rlm.readBlobSlice,
      durableHost === undefined
        ? undefined
        : (op, apply) => durableHost.step(contextSeq++, op, apply)
    )
    const scriptContext = async (
      args: Readonly<Record<string, Schema.Json>>,
      signal: AbortSignal
    ): Promise<Schema.Json> => {
      contextCalls += 1
      try {
        return await contextCall(args, signal)
      } finally {
        contextCalls -= 1
      }
    }
    const nestedCallId = nestedCallIds(
      options.parentToolCallId,
      `${NESTED_CALL_MARKERS[CODE_MODE_TOOL]}${callPrefix}`
    )
    let toolCalls = 0
    const locks = new Map<string, AbortableReadWriteLock>()
    const inGroup = async <A>(
      group: string | null,
      lockOptions: { readonly write: boolean; readonly signal: AbortSignal },
      effect: () => Promise<A>
    ): Promise<A> => {
      if (group === null) return effect()
      let lock = locks.get(group)
      if (lock === undefined) {
        lock = makeAbortableReadWriteLock()
        locks.set(group, lock)
      }
      const unlock = await lock.acquire(lockOptions.write, lockOptions.signal)
      try {
        lockOptions.signal.throwIfAborted()
        return await effect()
      } finally {
        unlock()
      }
    }
    const toolConcurrency = makeAbortableSemaphore(MAX_TOOL_CONCURRENCY)
    const limitTools = async <A>(signal: AbortSignal, effect: () => Promise<A>): Promise<A> => {
      const release = await toolConcurrency.acquire(signal)
      try {
        signal.throwIfAborted()
        return await effect()
      } finally {
        release()
      }
    }
    const halt = new AbortController()
    const pauseAbort = new AbortController()
    let pauseTimer: Timer | undefined
    let halted: PauseRequested | undefined
    const pauseScript = (cause: PauseRequested): void => {
      if (halted !== undefined) return
      halted = cause
      pauseAbort.abort(cause)
      pauseTimer = after(250, () => halt.abort(cause), { unref: true })
    }
    let suspended: ScriptSuspended | undefined
    let stickyLimitError: string | undefined
    const tripStickyLimit = (message: string): void => {
      if (stickyLimitError !== undefined) return
      stickyLimitError = message
      halt.abort(new Error(message))
    }

    const runDescribe = async (
      args: Readonly<Record<string, Schema.Json>>
    ): Promise<Schema.Json> => {
      const toolName = args["name"]
      const description =
        typeof toolName === "string" ? await options.describe?.(toolName) : undefined
      if (description === undefined) {
        throw new Error(`${String(toolName)} is not a tool Code Mode can call`)
      }
      return description
    }

    const runSearch = async (args: Readonly<Record<string, Schema.Json>>): Promise<Schema.Json> => {
      if (options.search === undefined) return []
      const rawQuery = args["query"]
      const query = typeof rawQuery === "string" ? rawQuery : ""
      const rawLimit = args["limit"]
      const limit =
        typeof rawLimit === "number" && Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : undefined
      const results = await options.search(query, limit)
      return [...results]
    }

    const runList = async (args: Readonly<Record<string, Schema.Json>>): Promise<Schema.Json> => {
      if (options.list === undefined) return []
      const rawNamespace = args["namespace"]
      const namespace =
        typeof rawNamespace === "string" && rawNamespace.length > 0 ? rawNamespace : undefined
      const results = await options.list(namespace)
      return [...results]
    }

    const runTool = (
      request: Readonly<Record<string, Schema.Json>>,
      signal: AbortSignal
    ): Promise<Schema.Json> => {
      const { name: requested, args, phase } = request
      const name = typeof requested === "string" ? requested.trim() : ""
      if (name.length === 0)
        return Promise.resolve(toolFailure("Tool name must not be empty", undefined, toolCalls))
      if (!isJsonObject(args))
        return Promise.resolve(
          toolFailure("Tool arguments must be a JSON object", undefined, toolCalls)
        )
      if (stickyLimitError !== undefined)
        return Promise.resolve(toolFailure(stickyLimitError, undefined, toolCalls))
      if (signal.aborted)
        return Promise.resolve(toolFailure("Code Mode was cancelled", undefined, toolCalls))
      if (toolCalls >= maxToolCalls) {
        const message = `Code Mode allows at most ${maxToolCalls} tool calls`
        tripStickyLimit(message)
        return Promise.resolve(toolFailure(message, undefined, toolCalls))
      }
      const toolCallId = nestedCallId(name, args)
      let entry: ScriptProgressTool = {
        phase_id: typeof request["phase_id"] === "string" ? request["phase_id"] : null,
        tool_call_id: toolCallId,
        name,
        phase: typeof phase === "string" ? phase : null,
        status: "running",
        changes_state: options.changesState?.(name) ?? false,
        args: trimmedArgs(args),
        preview: null
      }
      let recorded: NestedCallFacts = {}
      toolCalls++
      progressTools.set(toolCallId, entry)
      emitProgress()
      return inGroup(
        options.concurrencyGroup?.(name) ?? null,
        { write: entry.changes_state, signal },
        () =>
          limitTools(signal, () =>
            options.tool({
              onResolved: (resolvedId) => {
                entry = { ...entry, tool_call_id: resolvedId }
                progressTools.set(toolCallId, entry)
                emitProgress()
              },
              onSettled: (facts) => {
                recorded = facts
              },
              parentToolCallId: options.parentToolCallId,
              toolCallId,
              name,
              args,
              ...(entry.phase === null ? {} : { phase: entry.phase }),
              signal
            })
          )
      ).then(
        (value) => {
          progressTools.set(toolCallId, {
            ...entry,
            ...recorded,
            status: "completed",
            preview: resultPreview(value)
          })
          unreported.add(entry.tool_call_id)
          emitProgress()
          return {
            kind: "script_tool_result",
            status: "succeeded",
            value,
            toolCalls: toolCalls
          } as const
        },
        (cause: unknown) => {
          progressTools.set(toolCallId, {
            ...entry,
            ...recorded,
            status: "failed",
            preview: cause instanceof Error ? cause.message.slice(0, PREVIEW_CHARS) : null
          })
          unreported.add(entry.tool_call_id)
          emitProgress()
          if (cause instanceof PauseRequested) pauseScript(cause)
          return toolFailure(
            errorMessage(cause, "Tool call failed"),
            cause instanceof ToolExecutionError ? cause.preview : undefined,
            toolCalls
          )
        }
      )
    }

    const runAgent = (
      index: number,
      args: Readonly<Record<string, Schema.Json>>,
      signal: AbortSignal
    ): Promise<Schema.Json> =>
      args["context"] === undefined || args["context"] === null
        ? launchAgent(index, args, signal, undefined)
        : rlm
            .agentContext(args["context"], signal)
            .then((context) => launchAgent(index, args, signal, context))

    const launchAgent = (
      index: number,
      args: Readonly<Record<string, Schema.Json>>,
      signal: AbortSignal,
      context: ReadonlyArray<ScriptAgentContextRef> | undefined
    ): Promise<Schema.Json> => {
      const { prompt, mode, model, reasoningEffort, label, key, phase, schema } = args
      if (typeof prompt !== "string" || prompt.trim().length === 0)
        return Promise.reject(new Error("agent prompt must not be empty"))
      if (mode !== AGENT_MODE.research && mode !== AGENT_MODE.code && mode !== AGENT_MODE.work)
        return Promise.reject(new Error("agent mode must be research, code or work"))
      const directory = optionalBoundedText(args["workingDirectory"], "working_directory", 4096)
      if (mode === AGENT_MODE.code && directory === undefined)
        return Promise.reject(new Error("A code agent requires working_directory."))
      if (mode !== AGENT_MODE.code && directory !== undefined)
        return Promise.reject(new Error("Only a code agent takes working_directory."))
      const required = args["requiredTools"]
      if (required !== undefined && !Schema.is(RequiredAgentTools)(required))
        return Promise.reject(new Error("required_tools must list up to 64 tool names."))
      const requirements = {
        ...(directory === undefined ? {} : { workingDirectory: directory }),
        ...(required === undefined ? {} : { requiredTools: [...new Set(required)].sort() })
      }
      const normalizedLabel = optionalBoundedText(label, "agent label", 200)
      const normalizedModel = optionalBoundedText(model, "agent model", 512)
      const normalizedReasoningEffort = optionalBoundedText(
        reasoningEffort,
        "agent reasoning effort",
        128
      )
      if (normalizedReasoningEffort !== undefined && normalizedModel === undefined)
        return Promise.reject(new Error("agent reasoning_effort requires model"))
      const normalizedKey = optionalBoundedText(key, "agent key", 256)
      const normalizedPhase = optionalBoundedText(phase, "agent phase", 200)
      const normalizedSchema = isJsonObject(schema) ? schema : undefined
      const specification: ScriptAgentSpecification = {
        prompt,
        mode,
        ...requirements,
        ...(normalizedModel === undefined ? {} : { model: normalizedModel }),
        ...(normalizedReasoningEffort === undefined
          ? {}
          : { reasoningEffort: normalizedReasoningEffort }),
        ...(normalizedLabel === undefined ? {} : { label: normalizedLabel }),
        ...(normalizedKey === undefined ? {} : { key: normalizedKey }),
        ...(normalizedPhase === undefined ? {} : { phase: normalizedPhase }),
        ...(normalizedSchema === undefined ? {} : { schema: normalizedSchema }),
        ...(context === undefined || context.length === 0 ? {} : { context })
      }
      const { logicalKey, specificationHash } = nodeIdentity(specification)
      const agentRequest: ScriptAgentRequest = {
        ...specification,
        parentToolCallId: options.parentToolCallId,
        index,
        logicalKey,
        specificationHash,
        signal
      }
      const phaseId = typeof args["phase_id"] === "string" ? args["phase_id"] : null
      if (phaseId !== null && normalizedPhase !== undefined) registerPhase(phaseId, normalizedPhase)
      let progress: ScriptProgressAgent = {
        reused_tool_call_id: null,
        key: scriptAgentKey(logicalKey, specificationHash),
        phase_id: phaseId,
        child_attempts: [],
        index,
        label: agentRequest.label ?? agentRequest.phase ?? `Agent ${index + 1}`,
        phase: agentRequest.phase ?? "Workflow",
        mode,
        status: "running"
      }
      progressAgents.set(index, progress)
      emitProgress()
      const observer: ScriptAgentObserver = {
        reserveLaunch,
        recordReuse: (toolCallId) => {
          progress = { ...progress, reused_tool_call_id: toolCallId }
          progressAgents.set(index, progress)
          emitProgress()
        },
        recordChildAttempt: (event) => {
          progress = {
            ...progress,
            child_attempts: [
              ...progress.child_attempts.filter(
                (prior) => prior.parentToolCallId !== event.parentToolCallId
              ),
              event
            ]
          }
          progressAgents.set(index, progress)
          emitProgress()
          return Promise.resolve()
        },
        includeDeliverables: (items) => {
          rlm.includeDeliverables(items)
        }
      }
      return options.agent(agentRequest, observer).then(
        (value) => {
          progressAgents.set(index, { ...progress, status: "completed" })
          emitProgress()
          return {
            kind: "script_agent_result",
            status: "succeeded",
            launches: spentLaunches(),
            value
          } as const
        },
        (cause: unknown) => {
          progressAgents.set(index, { ...progress, status: "failed" })
          emitProgress()
          let code: ScriptError["code"] = "agent_failed"
          if (cause instanceof ScriptLaunchBudgetError) code = "budget_exhausted"
          else if (signal.aborted) code = "cancelled"
          return {
            kind: "script_agent_result",
            status: "failed",
            launches: spentLaunches(),
            error: {
              code,
              message: errorMessage(cause, "Script agent failed"),
              retryable: cause instanceof ToolExecutionError && cause.retryable === true
            }
          } as const
        }
      )
    }

    let stateMapPromise: Promise<Map<string, Schema.Json>> | undefined
    const pendingStateOps = new Map<string, ScriptStateOp>()

    const loadStateMap = (): Promise<Map<string, Schema.Json>> => {
      if (options.state === undefined) {
        return Promise.reject(
          new Error(
            "state is only available inside saved scripts. Save this script with script_save first, then run it via code_mode({ script: '<slug>' })."
          )
        )
      }
      if (stateMapPromise === undefined) {
        stateMapPromise = options.state.load().then(
          (loaded) => new Map(Object.entries(loaded)),
          (cause: unknown) => {
            stateMapPromise = undefined
            throw cause
          }
        )
      }
      return stateMapPromise
    }

    const runStateOp = async (
      request: Readonly<Record<string, Schema.Json>>
    ): Promise<Schema.Json> => {
      try {
        const map = await loadStateMap()
        const op = request["op"]
        if (op === "get") {
          const key = request["key"]
          if (typeof key !== "string" || key.length === 0 || key.length > MAX_STATE_KEY_LENGTH) {
            return {
              kind: "script_state_result",
              status: "failed",
              message: `state key must be 1-${MAX_STATE_KEY_LENGTH} characters`
            }
          }
          return {
            kind: "script_state_result",
            status: "succeeded",
            value: map.get(key) ?? null
          }
        }
        if (op === "put") {
          const key = request["key"]
          if (typeof key !== "string" || key.length === 0 || key.length > MAX_STATE_KEY_LENGTH) {
            return {
              kind: "script_state_result",
              status: "failed",
              message: `state key must be 1-${MAX_STATE_KEY_LENGTH} characters`
            }
          }
          const value = request["value"] ?? null
          let serialized: string | undefined
          try {
            serialized = JSON.stringify(value)
          } catch {
            return {
              kind: "script_state_result",
              status: "failed",
              message: `state value for "${key}" must be JSON-serializable`
            }
          }
          if (serialized === undefined) {
            return {
              kind: "script_state_result",
              status: "failed",
              message: `state value for "${key}" must be JSON-serializable`
            }
          }
          const serializedBytes = Buffer.byteLength(serialized, "utf8")
          if (serializedBytes > MAX_STATE_VALUE_BYTES) {
            return {
              kind: "script_state_result",
              status: "failed",
              message: `state value for "${key}" exceeds ${MAX_STATE_VALUE_BYTES} bytes`
            }
          }
          if (!map.has(key) && map.size >= MAX_STATE_KEYS) {
            return {
              kind: "script_state_result",
              status: "failed",
              message: `script state allows at most ${MAX_STATE_KEYS} keys`
            }
          }
          map.set(key, value)
          pendingStateOps.set(key, { kind: "put", key, value })
          return { kind: "script_state_result", status: "succeeded", value: true }
        }
        if (op === "delete") {
          const key = request["key"]
          if (typeof key !== "string" || key.length === 0) {
            return {
              kind: "script_state_result",
              status: "failed",
              message: "state key must not be empty"
            }
          }
          const existed = map.delete(key)
          pendingStateOps.set(key, { kind: "delete", key })
          return { kind: "script_state_result", status: "succeeded", value: existed }
        }
        if (op === "list" || op === "entries") {
          const prefix = typeof request["prefix"] === "string" ? request["prefix"] : ""
          const keys = [...map.keys()].filter((k) => k.startsWith(prefix)).sort()
          if (op === "list") {
            return { kind: "script_state_result", status: "succeeded", value: keys }
          }
          const entries: Record<string, Schema.Json> = {}
          for (const k of keys) {
            entries[k] = map.get(k) ?? null
          }
          return { kind: "script_state_result", status: "succeeded", value: entries }
        }
        return { kind: "script_state_result", status: "failed", message: "Unknown state operation" }
      } catch (cause: unknown) {
        return {
          kind: "script_state_result",
          status: "failed",
          message: errorMessage(cause, "State operation failed")
        }
      }
    }

    const runSubScript = async (
      request: Readonly<Record<string, Schema.Json>>,
      signal: AbortSignal
    ): Promise<Schema.Json> => {
      if (options.subScript === undefined) {
        return {
          kind: "script_subscript_result",
          status: "failed",
          message: "Saved sub-scripts are not available in this context"
        }
      }
      const ref = request["ref"]
      const args = request["args"]
      if (typeof ref !== "string" || ref.trim().length === 0) {
        return {
          kind: "script_subscript_result",
          status: "failed",
          message: "scripts.run requires a non-empty script ref"
        }
      }
      if (!isJsonObject(args)) {
        return {
          kind: "script_subscript_result",
          status: "failed",
          message: "scripts.run arguments must be a JSON object"
        }
      }
      try {
        const child = await options.subScript({ ref: ref.trim(), args, signal, deadlineMs })
        for (const tool of child.tools) {
          progressTools.set(tool.tool_call_id, tool)
          unreported.add(tool.tool_call_id)
        }
        if (child.tools.length > 0) emitProgress()
        if (child.status === SCRIPT_OUTCOME_STATUS.failed)
          return { kind: "script_subscript_result", status: "failed", message: child.error.message }
        rlm.includeDeliverables(child.deliverables)
        return { kind: "script_subscript_result", status: "succeeded", value: child.value }
      } catch (cause: unknown) {
        if (cause instanceof PauseRequested) pauseScript(cause)
        return {
          kind: "script_subscript_result",
          status: "failed",
          message: errorMessage(cause, `Sub-script "${ref}" failed`)
        }
      }
    }

    const runScratchOp = (request: Readonly<Record<string, Schema.Json>>): Promise<Schema.Json> =>
      dispatchScratchRpc(
        request,
        scratch === undefined
          ? undefined
          : () => (stagedScratch ??= scratch.beginRun(options.durable?.scratchSnapshot))
      )

    const busy = (outstanding: number): boolean =>
      outstanding > 0 ||
      contextCalls > 0 ||
      [...progressTools.values()].some(({ status }) => status === SCRIPT_PROGRESS_STATUS.running) ||
      [...progressAgents.values()].some(({ status }) => status === "running")

    const durableRpc = makeDurableRpc({
      host: options.durable,
      suspend: (suspension) => {
        suspended ??= new ScriptSuspended(suspension)
        halt.abort(suspended)
      },
      beforeContinue: async () => {
        if (options.state !== undefined && pendingStateOps.size > 0) {
          await options.state.commit([...pendingStateOps.values()])
          pendingStateOps.clear()
        }
        return (await stagedScratch)?.pendingWrites() ?? []
      }
    })

    const sdk = options.sdk === undefined ? {} : await options.sdk()
    const useReplTransform = options.replTransform ?? repl !== undefined
    const cellCode = useReplTransform ? transformReplCell(prepared.code).code : prepared.code
    const harness = buildScript(cellCode, {
      limits: { maxAgents, maxToolCalls, timeoutMs },
      argsJson,
      sdkJson: JSON.stringify(sdk),
      repl: useReplTransform
    })
    const runtimeOptions: CodeModeOptions = {
      harness,
      nowMs: options.startedAtMs ?? currentMillis(),
      signal: AbortSignal.any([options.signal, halt.signal]),
      timeoutMs,
      ...(options.maxSyncSliceMs === undefined ? {} : { maxSyncSliceMs: options.maxSyncSliceMs }),
      ...(options.maxTotalCpuMs === undefined ? {} : { maxTotalCpuMs: options.maxTotalCpuMs }),
      maxCalls: maxAgents + maxToolCalls + MAX_PARALLEL_ITEMS,
      maxControlCalls: MAX_CONTROL_CALLS,
      isControlCall: (name) => CONTROL_RPCS.has(name),
      isBoundedControlCall: (name) => BOUNDED_CONTROL_RPCS.has(name),
      maxConcurrency: maxAgents + maxToolCalls + MAX_PARALLEL_ITEMS,
      maxOutputBytes: options.maxOutputBytes ?? SCRIPT_OUTPUT_BYTES,
      runtimeName: CODE_MODE_RUNTIME_NAME,
      call: ({ name, args, signal, outstanding }) => {
        if (halted !== undefined) return Promise.reject(halted)
        if (suspended !== undefined) return Promise.reject(suspended)
        const callSignal = AbortSignal.any([signal, pauseAbort.signal])
        if (name === SCRIPT_RPC_WAIT) return durableRpc.wait(args, busy(outstanding))
        if (name === SCRIPT_RPC_CONTINUE) return durableRpc.continueAsNew(args, busy(outstanding))
        if (durableRpc.isTransitionPending())
          return Promise.reject(
            new Error("Await the current wait or continueAsNew before other calls")
          )
        if (name === SCRIPT_RPC_PHASE) {
          const { title, id } = args
          if (typeof title === "string" && typeof id === "string") {
            registerPhase(id, title)
            emitProgress()
          }
          return Promise.resolve(null)
        }
        if (name === SCRIPT_RPC_LOG) {
          const message = args["message"]
          if (typeof message === "string") logCollector.add(message)
          return Promise.resolve({ truncated: logCollector.isTruncated() })
        }
        if (name === SCRIPT_RPC_BUDGET) {
          const now = performance.now()
          const elapsedMs = Math.max(0, Math.round(now - clockStartMs))
          return Promise.resolve({
            elapsedMs,
            remainingMs: Math.max(0, Math.round(deadlineMs - now)),
            timeoutMs
          })
        }
        if (name === SCRIPT_RPC_DESCRIBE) return runDescribe(args)
        if (name === SCRIPT_RPC_SEARCH) return runSearch(args)
        if (name === SCRIPT_RPC_LIST) return runList(args)
        if (name === SCRIPT_RPC_TOOL) return runTool(args, callSignal)
        if (name === SCRIPT_RPC_AGENT) return runAgent(agentCount++, args, callSignal)
        if (name === SCRIPT_RPC_STATE) return runStateOp(args)
        if (name === SCRIPT_RPC_SCRATCH) return runScratchOp(args)
        if (name === SCRIPT_RPC_SUBSCRIPT) return runSubScript(args, callSignal)
        if (name === SCRIPT_RPC_BLOB) return rlm.blob(args, callSignal)
        if (name === SCRIPT_RPC_DELIVER) return rlm.deliver(args, callSignal)
        if (name === SCRIPT_RPC_LLM) return rlm.llm(args, callSignal)
        if (name === SCRIPT_RPC_DECIDE) return rlm.decide(args, callSignal)
        if (name === SCRIPT_RPC_CONTEXT) return scriptContext(args, callSignal)
        if (name === SCRIPT_RPC_NOW) return durableRpc.now()
        return Promise.reject(new Error(`${name} is not available in Code Mode`))
      }
    }
    let runResult: { readonly outcome: CodeModeOutcome; readonly healthy: boolean }
    if (repl !== undefined) {
      replKeep = false
      replNextReset = "previous script became unhealthy"
    }
    try {
      runResult =
        repl === undefined
          ? { outcome: await executeCodeMode(runtimeOptions), healthy: true }
          : await repl.run(runtimeOptions)
    } finally {
      pauseTimer?.cancel()
    }
    const outcome = runResult.outcome
    if (halted !== undefined) {
      replKeep = runResult.healthy
      replNextReset = runResult.healthy ? undefined : "previous script paused"
      throw halted
    }
    if (suspended !== undefined) {
      replKeep = false
      replNextReset = "previous script suspended"
      throw suspended
    }
    if (!runResult.healthy) {
      replKeep = false
      replNextReset = replResetReasonFor(outcome)
    } else {
      replKeep = true
      replNextReset = undefined
    }
    const logs = logCollector.snapshot()
    const tools = [...progressTools.values()]
    const calls = tools.map((tool) => tool.name)
    const failed = (error: ScriptError): ScriptOutcome => ({
      status: SCRIPT_OUTCOME_STATUS.failed,
      error: options.callIdPrefix === undefined ? withScriptEffects(error, tools) : error,
      tools,
      calls,
      logs,
      phases: [...progressPhases],
      agents: [...progressAgents.values()],
      ...resetField
    })
    if (stickyLimitError !== undefined) {
      replKeep = false
      replNextReset = "previous script hit a runtime limit"
      return failed({ code: "budget_exhausted", message: stickyLimitError, retryable: false })
    }
    if (outcome.status === "failed")
      return failed({ ...scriptFailure(outcome.reason), message: outcome.error })
    if (!isScriptEnvelope(outcome.value)) {
      replKeep = false
      replNextReset = "previous script returned an invalid envelope"
      return failed({
        code: "internal",
        message: "Code Mode returned an invalid envelope",
        retryable: true
      })
    }
    if (outcome.value.status === SCRIPT_ENVELOPE_STATUS.failed) {
      if (isOutOfMemoryError(outcome.value.error.message)) {
        replKeep = false
        replNextReset = "previous script ran out of memory"
      }
      const { line, ...error } = outcome.value.error
      const where = line === undefined ? "" : ` (script line ${line})`
      return failed({ ...error, message: readableRuntimeError(error.message) + where })
    }
    if (options.state !== undefined && pendingStateOps.size > 0) {
      try {
        await options.state.commit([...pendingStateOps.values()])
      } catch (cause: unknown) {
        return failed({
          code: "internal",
          message: errorMessage(cause, "Could not commit script state"),
          retryable: true
        })
      }
    }
    if (stagedScratch !== undefined) {
      try {
        await (await stagedScratch).commit()
      } catch (cause: unknown) {
        return failed({
          code: "internal",
          message: errorMessage(cause, "Could not commit session scratch"),
          retryable: false
        })
      }
    }
    return {
      status: SCRIPT_OUTCOME_STATUS.completed,
      phase_entries: [...phaseEntries.values()],
      value: outcome.value.value,
      calls,
      tools,
      logs,
      phases: [...progressPhases],
      deliverables: rlm.deliverables(),
      ...resetField
    }
  } finally {
    if (repl !== undefined) {
      await repl.finish({
        keep: replKeep,
        ...(replNextReset === undefined ? {} : { resetReason: replNextReset })
      })
    }
  }
}
