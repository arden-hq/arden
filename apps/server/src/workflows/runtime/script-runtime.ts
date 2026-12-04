import { PauseRequested, ToolExecutionError } from "@arden-hq/loop"
import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { errorMessage } from "@arden-hq/std/errors"
import { Schema } from "effect"
import { CODE_MODE_TOOL, NESTED_CALL_MARKERS } from "../../persistence/tools/tool-roles.js"
import type { ScriptStateOp } from "../../persistence/scripts/saved-store.js"
import { scriptAgentKey } from "../../persistence/workflows/script-identity.js"
import { workflowNodeIdentity } from "../identity.js"
import {
  CODE_MODE_RUNTIME_NAME,
  SCRIPT_BINDING_NAMES,
  executeCodeMode,
  readableRuntimeError,
  type CodeModeOutcome
} from "./code-mode-runtime.js"
import {
  makeAbortableReadWriteLock,
  makeAbortableSemaphore,
  type AbortableReadWriteLock
} from "./concurrency.js"
import type { NestedCallFacts, ScriptAgentObserver, ScriptAgentRequest } from "./contract.js"
import { LOG_MAX_LINE_CHARS, LOG_MAX_LINES, createLogCollector } from "./log-collector.js"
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
  SCRIPT_ENVELOPE_STATUS,
  SCRIPT_OUTCOME_STATUS,
  isScriptEnvelope,
  type ScriptError,
  type ScriptOutcome,
  type ScriptProgress,
  type ScriptProgressAgent
} from "./script-outcome.js"

const DEFAULT_MAX_AGENTS = 100
const MAX_TOOL_CALLS = 1_000
const MAX_CONTROL_CALLS = 20_000
const MAX_TOOL_CONCURRENCY = 4
const MAX_PARALLEL_ITEMS = 4_096
const MAX_BRANCH_NAME = 60
const SCRIPT_TIMEOUT_MS = 30 * 60 * 1_000
const SCRIPT_OUTPUT_BYTES = 8 * 1_024 * 1_024
const MAX_NOT_UNDONE_NAMES = 12

const SCRIPT_RPC_PHASE = "__script_phase"
const SCRIPT_RPC_DESCRIBE = "__script_describe"
const SCRIPT_RPC_TOOL = "__script_tool"
const SCRIPT_RPC_AGENT = "__script_agent"
const SCRIPT_RPC_STATE = "__script_state"
const SCRIPT_RPC_SUBSCRIPT = "__script_subscript"
const SCRIPT_RPC_LOG = "__script_log"

const CONTROL_RPCS: ReadonlySet<string> = new Set([
  SCRIPT_RPC_PHASE,
  SCRIPT_RPC_DESCRIBE,
  SCRIPT_RPC_STATE,
  SCRIPT_RPC_LOG
])

const MAX_STATE_KEYS = 2_000
const MAX_STATE_KEY_LENGTH = 256
const MAX_STATE_VALUE_BYTES = 512 * 1_024

export class ScriptLaunchBudgetError extends Error {}

export interface ScriptOptions {
  readonly code: string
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
  readonly timeoutMs?: number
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
  readonly concurrencyGroup?: ((name: string) => string | null) | undefined
  readonly onProgress?: (progress: ScriptProgress) => void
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
      }) => Promise<Schema.Json>)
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

const toolFailure = (message: string, preview?: string) =>
  ({
    kind: "script_tool_result",
    status: "failed",
    message,
    ...(preview === undefined ? {} : { preview })
  }) as const

const scriptFailure = (
  reason: Extract<CodeModeOutcome, { readonly status: "failed" }>["reason"]
): { readonly code: ScriptError["code"]; readonly retryable: boolean } => {
  switch (reason) {
    case "cancelled":
      return { code: "cancelled", retryable: false }
    case "timed_out":
      return { code: "timed_out", retryable: true }
    case "cpu_limit":
      return { code: "timed_out", retryable: false }
    case "limit_exceeded":
      return { code: "budget_exhausted", retryable: false }
    case "runtime":
      return { code: "internal", retryable: true }
  }
}

const failureMessage = (
  message: string,
  line: number | undefined,
  tools: ReadonlyArray<Pick<ScriptProgressTool, "name" | "status" | "changes_state">>
): string => {
  const where = line === undefined ? "" : ` (script line ${line})`
  const counts = new Map<string, number>()
  for (const tool of tools) {
    if (tool.changes_state && tool.status !== SCRIPT_PROGRESS_STATUS.failed) {
      counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1)
    }
  }
  if (counts.size === 0) return `${message}${where}`
  const shown = [...counts].slice(0, MAX_NOT_UNDONE_NAMES)
  const names = shown.map(([name, count]) => (count > 1 ? `${name} x${count}` : name)).join(", ")
  const more = counts.size > shown.length ? `, and ${counts.size - shown.length} more` : ""
  return `${message}${where}. Already done before the failure and not undone: ${names}${more}.`
}

const USER_BINDING_PARAMS = SCRIPT_BINDING_NAMES.map((name) => JSON.stringify(name)).join(", ")

const buildScript = (userCode: string, maxAgents: number, argsJson: string): string => `
    const __rpc = globalThis.tools.call;
    delete globalThis.tools;
    const __AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const __userCode = ${JSON.stringify(userCode)};
    const __state = { phase: undefined, phaseId: null, phaseCount: 0, logCount: 0, logsDone: false, phases: [], calls: 0, launches: 0, occurrences: new Map() };
    const __limit = ${maxAgents};
    const __maxItems = ${MAX_PARALLEL_ITEMS};
    const __maxBranchName = ${MAX_BRANCH_NAME};
    const args = Object.freeze(JSON.parse(${JSON.stringify(argsJson)}));
    const phase = (title) => {
      const value = String(title).trim();
      if (!value) throw new TypeError("phase title must not be empty");
      __state.phase = value;
      __state.phaseId = "phase:" + __state.phaseCount++;
      if (__state.phases[__state.phases.length - 1] !== value) __state.phases.push(value);
      __rpc("${SCRIPT_RPC_PHASE}", { title: value, id: __state.phaseId }).catch(() => undefined);
    };
    const log = (message) => {
      if (__state.logsDone) return;
      const text = String(message).slice(0, ${LOG_MAX_LINE_CHARS});
      __state.logCount += 1;
      if (__state.logCount > ${LOG_MAX_LINES}) __state.logsDone = true;
      __rpc("${SCRIPT_RPC_LOG}", { message: text })
        .then((res) => { if (res && res.truncated) __state.logsDone = true; })
        .catch(() => undefined);
    };
    const describe = (name) => __rpc("${SCRIPT_RPC_DESCRIBE}", { name: String(name) });
    const __show = (value) => {
      if (typeof value === "string") return value;
      if (typeof value === "function") return "[function " + (value.name || "anonymous") + "]";
      try { const json = JSON.stringify(value); if (json !== undefined) return json; } catch (_) {}
      try { return String(value); } catch (_) { return "[unprintable " + typeof value + "]"; }
    };
    const tools = Object.freeze({
      describe,
      call: async (name, callArgs = {}) => {
        if (typeof name !== "string") throw new TypeError("tools.call expects the tool name as a string, got " + __show(name).slice(0, 200));
        if (callArgs === null || typeof callArgs !== "object" || Array.isArray(callArgs)) {
          throw new TypeError("tools.call arguments for " + name + " must be an object, got " + __show(callArgs).slice(0, 200));
        }
        const response = await __rpc("${SCRIPT_RPC_TOOL}", {
          phase_id: __state.phaseId,
          name: String(name),
          args: callArgs,
          phase: __state.phase === undefined ? null : __state.phase
        });
        if (response && response.kind === "script_tool_result") {
          if (response.status === "succeeded") return response.value;
          const error = new Error(response.message);
          if (typeof response.preview === "string") error.preview = response.preview;
          throw error;
        }
        throw new Error("the tool returned an invalid host envelope");
      }
    });
    const agent = async (prompt, options = {}) => {
      if (__state.calls >= __limit) throw new Error("script agent-call budget exhausted");
      __state.calls += 1;
      const request = {
        prompt: String(prompt),
        mode: options.mode === "code" || options.mode === "work" ? options.mode : "research",
        model: options.model === undefined ? undefined : String(options.model),
        reasoningEffort: options.reasoning_effort === undefined ? undefined : String(options.reasoning_effort),
        label: options.label === undefined ? undefined : String(options.label),
        key: options.key === undefined ? undefined : String(options.key),
        phase: options.phase === undefined ? __state.phase : String(options.phase),
        schema: options.schema
      };
      const fp = JSON.stringify(request);
      const occ = __state.occurrences.get(fp) || 0;
      __state.occurrences.set(fp, occ + 1);
      request.occurrence = occ;
      request.phase_id = options.phase === undefined ? __state.phaseId : "override:" + String(options.phase);
      const response = await __rpc("${SCRIPT_RPC_AGENT}", request);
      if (!response || response.kind !== "script_agent_result") throw new Error("the agent returned an invalid host envelope");
      __state.launches = response.launches;
      if (response.status === "succeeded") return response.value;
      const error = new Error(response.error.message);
      error.code = response.error.code;
      error.retryable = response.error.retryable;
      throw error;
    };
    const __describe = (error) => {
      if (error !== null && typeof error === "object" && typeof error.message === "string") {
        const name = typeof error.name === "string" && error.name !== "" && error.name !== "Error" ? error.name + ": " : "";
        return name + error.message;
      }
      return "script threw " + __show(error);
    };
    const __firstInputLine = (stack) => {
      if (typeof stack !== "string") return undefined;
      const match = /<input>:(\\d+)/.exec(stack);
      return match ? Number(match[1]) : undefined;
    };
    const __probeStack = await new __AsyncFunction(${JSON.stringify('"use strict";\nreturn new Error().stack;')})();
    const __probeLine = __firstInputLine(__probeStack);
    const __lineBase = __probeLine === undefined ? 3 : __probeLine - 1;
    const __lineOf = (error) => {
      if (!error || typeof error.stack !== "string") return undefined;
      for (const match of error.stack.matchAll(/<input>:(\\d+)/g)) {
        const line = Number(match[1]) - __lineBase;
        if (line >= 1) return line;
      }
      return undefined;
    };
    const __named = (name) => name === undefined ? {} : { name };
    const __branchSucceeded = (value, name) => ({ kind: "workflow_branch", ...__named(name), status: "${SCRIPT_ENVELOPE_STATUS.succeeded}", value });
    const __branchFailed = (error, name) => ({
      kind: "workflow_branch",
      ...__named(name),
      status: "${SCRIPT_ENVELOPE_STATUS.failed}",
      error: { code: "branch_failed", message: __describe(error).slice(0, 2000), retryable: Boolean(error && error.retryable === true) }
    });
    const __isBranchOutcome = (v) => v !== null && typeof v === "object" && v.kind === "workflow_branch" && (v.status === "succeeded" || v.status === "failed");
    const __entries = (input, api) => {
      if (Array.isArray(input)) {
        if (input.length > __maxItems) throw new TypeError(api + " accepts at most " + __maxItems + " entries");
        return { names: undefined, values: input };
      }
      if (input === null || typeof input !== "object") throw new TypeError(api + " expects an array or an object of named entries");
      const names = Object.keys(input);
      if (names.length > __maxItems) throw new TypeError(api + " accepts at most " + __maxItems + " entries");
      for (const name of names) {
        if (name.trim() === "") throw new TypeError(api + " branch names must not be empty");
        if (name !== name.trim()) throw new TypeError(api + " branch name " + JSON.stringify(name) + " must not start or end with spaces");
        if (name.length > __maxBranchName) throw new TypeError(api + " branch name " + JSON.stringify(name) + " must be at most " + __maxBranchName + " characters");
      }
      return { names, values: names.map((name) => input[name]) };
    };
    const __fanOut = async ({ names, values }, run) => {
      const outcomes = await Promise.all(values.map((v, i) => run(v, i, names && names[i])));
      return names === undefined ? outcomes : Object.fromEntries(names.map((n, i) => [n, outcomes[i]]));
    };
    const parallel = async (thunks) => {
      const entries = __entries(thunks, "parallel");
      const bad = entries.values.findIndex((t) => typeof t !== "function");
      if (bad !== -1) {
        const label = entries.names ? entries.names[bad] : "#" + bad;
        throw new TypeError("parallel entries must be functions that start the work, like () => tools.call(...); entry " + label + " is " + __show(entries.values[bad]).slice(0, 120) + ". Wrap it in () => ...");
      }
      return __fanOut(entries, async (thunk, _i, name) => {
        try { return __branchSucceeded(await thunk(), name); }
        catch (error) { return __branchFailed(error, name); }
      });
    };
    const pipeline = async (items, ...stages) => {
      const entries = __entries(items, "pipeline");
      if (stages.some((s) => typeof s !== "function")) throw new TypeError("pipeline stages must be functions");
      return __fanOut(entries, async (item, index, key) => {
        const outcome = __isBranchOutcome(item);
        const name = key !== undefined ? key : (outcome && typeof item.name === "string" ? item.name : undefined);
        if (outcome && item.status === "failed") return { ...item, ...__named(name) };
        try {
          let value = outcome ? item.value : item;
          for (const stage of stages) value = await stage(value, index, item);
          return __branchSucceeded(value, name);
        } catch (error) { return __branchFailed(error, name); }
      });
    };
    const budget = Object.freeze({ total: __limit, spent: () => __state.launches, remaining: () => __limit - __state.launches });
    const __stateCall = async (op, payload = {}) => {
      const response = await __rpc("${SCRIPT_RPC_STATE}", { op, ...payload });
      if (response && response.kind === "script_state_result") {
        if (response.status === "succeeded") return response.value;
        throw new Error(response.message);
      }
      throw new Error("state returned an invalid host envelope");
    };
    const state = Object.freeze({
      get: (key) => __stateCall("get", { key: String(key) }),
      put: (key, value) => __stateCall("put", { key: String(key), value: value === undefined ? null : value }),
      delete: (key) => __stateCall("delete", { key: String(key) }),
      list: (prefix) => __stateCall("list", prefix === undefined ? {} : { prefix: String(prefix) }),
      entries: (prefix) => __stateCall("entries", prefix === undefined ? {} : { prefix: String(prefix) })
    });
    const scripts = Object.freeze({
      run: async (ref, callArgs = {}) => {
        if (typeof ref !== "string" || !ref.trim()) throw new TypeError("scripts.run expects a saved script slug (like 'job-radar' or 'job-radar@v2')");
        if (callArgs === null || typeof callArgs !== "object" || Array.isArray(callArgs)) {
          throw new TypeError("scripts.run arguments for " + ref + " must be an object");
        }
        const response = await __rpc("${SCRIPT_RPC_SUBSCRIPT}", { ref: ref.trim(), args: callArgs });
        if (response && response.kind === "script_subscript_result") {
          if (response.status === "succeeded") return response.value;
          throw new Error(response.message);
        }
        throw new Error("scripts.run returned an invalid host envelope");
      }
    });
    try {
      const __userFn = new __AsyncFunction(${USER_BINDING_PARAMS}, ${JSON.stringify('"use strict";\n')} + __userCode);
      const __value = await __userFn(tools, describe, agent, parallel, pipeline, phase, log, args, budget, state, scripts);
      return { status: "${SCRIPT_ENVELOPE_STATUS.succeeded}", value: __value === undefined ? null : __value, logs: [], phases: __state.phases };
    } catch (error) {
      return {
        status: "${SCRIPT_ENVELOPE_STATUS.failed}",
        error: {
          code: error && typeof error.code === "string" ? error.code : "coordinator_failed",
          message: __describe(error).slice(0, 2000),
          retryable: Boolean(error && error.retryable === true),
          ...(__lineOf(error) === undefined ? {} : { line: __lineOf(error) }),
          ...(error && typeof error.preview === "string" ? { preview: error.preview.slice(0, 300) } : {})
        },
        logs: [],
        phases: __state.phases
      };
    }
  `

export const executeScript = async (options: ScriptOptions): Promise<ScriptOutcome> => {
  const maxAgents = options.maxAgents ?? DEFAULT_MAX_AGENTS
  const maxToolCalls = options.maxToolCalls ?? MAX_TOOL_CALLS
  const argsJson = JSON.stringify(options.args)
  const logCollector = createLogCollector()
  let localLaunches = 0
  let agentCount = 0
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
      tools
    })
  }
  const nestedCallId = nestedCallIds(
    options.parentToolCallId,
    `${NESTED_CALL_MARKERS[CODE_MODE_TOOL]}${options.callIdPrefix ?? ""}`
  )
  const toolCalls: string[] = []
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
  let halted: PauseRequested | undefined
  let stickyLimitError: string | undefined
  const tripStickyLimit = (message: string): void => {
    if (stickyLimitError !== undefined) return
    stickyLimitError = message
    halt.abort(new Error(message))
  }

  const runDescribe = async (args: Readonly<Record<string, Schema.Json>>): Promise<Schema.Json> => {
    const toolName = args["name"]
    const description =
      typeof toolName === "string" ? await options.describe?.(toolName) : undefined
    if (description === undefined) {
      throw new Error(`${String(toolName)} is not a tool Code Mode can call`)
    }
    return description
  }

  const runTool = (
    request: Readonly<Record<string, Schema.Json>>,
    signal: AbortSignal
  ): Promise<Schema.Json> => {
    const { name, args, phase } = request
    if (typeof name !== "string" || name.length === 0)
      return Promise.resolve(toolFailure("Tool name must not be empty"))
    if (!isJsonObject(args))
      return Promise.resolve(toolFailure("Tool arguments must be a JSON object"))
    if (stickyLimitError !== undefined) return Promise.resolve(toolFailure(stickyLimitError))
    if (signal.aborted) return Promise.resolve(toolFailure("Code Mode was cancelled"))
    if (toolCalls.length >= maxToolCalls) {
      const message = `Code Mode allows at most ${maxToolCalls} tool calls`
      tripStickyLimit(message)
      return Promise.resolve(toolFailure(message))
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
    toolCalls.push(name)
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
        return { kind: "script_tool_result", status: "succeeded", value } as const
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
        if (cause instanceof PauseRequested) {
          halted ??= cause
          halt.abort(cause)
        }
        return toolFailure(
          errorMessage(cause, "Tool call failed"),
          cause instanceof ToolExecutionError ? cause.preview : undefined
        )
      }
    )
  }

  const runAgent = (
    index: number,
    args: Readonly<Record<string, Schema.Json>>,
    signal: AbortSignal
  ): Promise<Schema.Json> => {
    const { prompt, mode, model, reasoningEffort, label, key, occurrence, phase, schema } = args
    if (typeof prompt !== "string" || prompt.trim().length === 0)
      return Promise.reject(new Error("agent prompt must not be empty"))
    if (mode !== AGENT_MODE.research && mode !== AGENT_MODE.code && mode !== AGENT_MODE.work)
      return Promise.reject(new Error("agent mode must be research, code or work"))
    if (typeof occurrence !== "number" || !Number.isInteger(occurrence) || occurrence < 0)
      return Promise.reject(new Error("agent occurrence must be a natural number"))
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
    const identity = workflowNodeIdentity({
      prompt,
      mode,
      ...(normalizedModel === undefined ? {} : { model: normalizedModel }),
      ...(normalizedReasoningEffort === undefined
        ? {}
        : { reasoningEffort: normalizedReasoningEffort }),
      label: normalizedLabel,
      key: normalizedKey,
      phase: normalizedPhase,
      schema: normalizedSchema,
      occurrence,
      executionProfileHash: options.executionProfileHash
    })
    const logicalKey =
      options.callIdPrefix === undefined
        ? identity.logicalKey
        : `${options.callIdPrefix}${identity.logicalKey}`
    const agentRequest: ScriptAgentRequest = {
      parentToolCallId: options.parentToolCallId,
      index,
      occurrence,
      logicalKey,
      specificationHash: identity.specificationHash,
      prompt,
      mode,
      ...(normalizedModel === undefined ? {} : { model: normalizedModel }),
      ...(normalizedReasoningEffort === undefined
        ? {}
        : { reasoningEffort: normalizedReasoningEffort }),
      ...(normalizedLabel === undefined ? {} : { label: normalizedLabel }),
      ...(normalizedKey === undefined ? {} : { key: normalizedKey }),
      ...(normalizedPhase === undefined ? {} : { phase: normalizedPhase }),
      ...(normalizedSchema === undefined ? {} : { schema: normalizedSchema }),
      signal
    }
    const phaseId = typeof args["phase_id"] === "string" ? args["phase_id"] : null
    if (phaseId !== null && normalizedPhase !== undefined) registerPhase(phaseId, normalizedPhase)
    let progress: ScriptProgressAgent = {
      reused_tool_call_id: null,
      key: scriptAgentKey(logicalKey, identity.specificationHash),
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
      const value = await options.subScript({ ref: ref.trim(), args, signal })
      return { kind: "script_subscript_result", status: "succeeded", value }
    } catch (cause: unknown) {
      if (cause instanceof PauseRequested) {
        halted ??= cause
        halt.abort(cause)
      }
      return {
        kind: "script_subscript_result",
        status: "failed",
        message: errorMessage(cause, `Sub-script "${ref}" failed`)
      }
    }
  }

  const harness = buildScript(options.code, maxAgents, argsJson)
  const outcome = await executeCodeMode({
    harness,
    signal: AbortSignal.any([options.signal, halt.signal]),
    timeoutMs: options.timeoutMs ?? SCRIPT_TIMEOUT_MS,
    ...(options.maxSyncSliceMs === undefined ? {} : { maxSyncSliceMs: options.maxSyncSliceMs }),
    ...(options.maxTotalCpuMs === undefined ? {} : { maxTotalCpuMs: options.maxTotalCpuMs }),
    maxCalls: maxAgents + maxToolCalls + MAX_PARALLEL_ITEMS,
    maxControlCalls: MAX_CONTROL_CALLS,
    isControlCall: (name) => CONTROL_RPCS.has(name),
    maxConcurrency: maxAgents + maxToolCalls + MAX_PARALLEL_ITEMS,
    maxOutputBytes: options.maxOutputBytes ?? SCRIPT_OUTPUT_BYTES,
    runtimeName: CODE_MODE_RUNTIME_NAME,
    call: ({ name, args, signal }) => {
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
      if (name === SCRIPT_RPC_DESCRIBE) return runDescribe(args)
      if (name === SCRIPT_RPC_TOOL) return runTool(args, signal)
      if (name === SCRIPT_RPC_AGENT) return runAgent(agentCount++, args, signal)
      if (name === SCRIPT_RPC_STATE) return runStateOp(args)
      if (name === SCRIPT_RPC_SUBSCRIPT) return runSubScript(args, signal)
      return Promise.reject(new Error(`${name} is not available in Code Mode`))
    }
  })

  if (halted !== undefined) throw halted
  const agents = [...progressAgents.values()]
  const logs = logCollector.snapshot()
  if (stickyLimitError !== undefined) {
    return {
      status: SCRIPT_OUTCOME_STATUS.failed,
      error: {
        code: "budget_exhausted",
        message: stickyLimitError,
        retryable: false
      },
      calls: toolCalls,
      logs,
      phases: [...progressPhases],
      agents
    }
  }
  if (outcome.status === "failed") {
    const failure = scriptFailure(outcome.reason)
    return {
      status: SCRIPT_OUTCOME_STATUS.failed,
      error: {
        code: failure.code,
        message: outcome.error,
        retryable: failure.retryable
      },
      calls: toolCalls,
      logs,
      phases: [...progressPhases],
      agents
    }
  }
  if (!isScriptEnvelope(outcome.value)) {
    return {
      status: SCRIPT_OUTCOME_STATUS.failed,
      error: {
        code: "internal",
        message: "Code Mode returned an invalid envelope",
        retryable: true
      },
      calls: toolCalls,
      logs,
      phases: [...progressPhases],
      agents
    }
  }
  if (outcome.value.status === SCRIPT_ENVELOPE_STATUS.failed) {
    const { line, ...error } = outcome.value.error
    return {
      status: SCRIPT_OUTCOME_STATUS.failed,
      error: {
        ...error,
        message: failureMessage(readableRuntimeError(error.message), line, [
          ...progressTools.values()
        ])
      },
      calls: toolCalls,
      logs,
      phases: [...progressPhases],
      agents
    }
  }
  if (options.state !== undefined && pendingStateOps.size > 0) {
    try {
      await options.state.commit([...pendingStateOps.values()])
    } catch (cause: unknown) {
      return {
        status: SCRIPT_OUTCOME_STATUS.failed,
        error: {
          code: "internal",
          message: errorMessage(cause, "Could not commit script state"),
          retryable: true
        },
        calls: toolCalls,
        logs,
        phases: [...progressPhases],
        agents
      }
    }
  }
  return {
    status: SCRIPT_OUTCOME_STATUS.completed,
    phase_entries: [...phaseEntries.values()],
    value: outcome.value.value,
    calls: toolCalls,
    tools: [...progressTools.values()],
    logs,
    phases: [...progressPhases]
  }
}
