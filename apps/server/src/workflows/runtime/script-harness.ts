import { LOG_MAX_LINE_CHARS, LOG_MAX_LINES } from "./log-collector.js"
import { RESERVED_REPL_NAMES } from "./repl-names.js"
import { SCRIPT_ENVELOPE_STATUS } from "./script-outcome.js"
import { DEFAULT_MAX_SUBCALL_CONCURRENCY } from "./script-rlm.js"

export const MAX_PARALLEL_ITEMS = 4_096
const MAX_BRANCH_NAME = 60

export const SCRIPT_RPC_PHASE = "__script_phase"
export const SCRIPT_RPC_DESCRIBE = "__script_describe"
export const SCRIPT_RPC_SEARCH = "__script_search"
export const SCRIPT_RPC_LIST = "__script_list"
export const SCRIPT_RPC_TOOL = "__script_tool"
export const SCRIPT_RPC_AGENT = "__script_agent"
export const SCRIPT_RPC_STATE = "__script_state"
export const SCRIPT_RPC_SCRATCH = "__script_scratch"
export const SCRIPT_RPC_SUBSCRIPT = "__script_subscript"
export const SCRIPT_RPC_LOG = "__script_log"
export const SCRIPT_RPC_BUDGET = "__script_budget"
export const SCRIPT_RPC_BLOB = "__script_blob"
export const SCRIPT_RPC_DELIVER = "__script_deliver"
export const SCRIPT_RPC_LLM = "__script_llm"
export const SCRIPT_RPC_DECIDE = "__script_decide"
export const SCRIPT_RPC_CONTEXT = "__script_context"
export const SCRIPT_RPC_NOW = "__script_now"
export const SCRIPT_RPC_WAIT = "__script_wait"
export const SCRIPT_RPC_CONTINUE = "__script_continue"

export const CONTROL_RPCS: ReadonlySet<string> = new Set([
  SCRIPT_RPC_PHASE,
  SCRIPT_RPC_DESCRIBE,
  SCRIPT_RPC_SEARCH,
  SCRIPT_RPC_LIST,
  SCRIPT_RPC_STATE,
  SCRIPT_RPC_SCRATCH,
  SCRIPT_RPC_LOG,
  SCRIPT_RPC_BUDGET,
  SCRIPT_RPC_BLOB,
  SCRIPT_RPC_DELIVER,
  SCRIPT_RPC_LLM,
  SCRIPT_RPC_DECIDE,
  SCRIPT_RPC_CONTEXT,
  SCRIPT_RPC_NOW,
  SCRIPT_RPC_WAIT,
  SCRIPT_RPC_CONTINUE
])

export const BOUNDED_CONTROL_RPCS: ReadonlySet<string> = new Set([
  SCRIPT_RPC_DESCRIBE,
  SCRIPT_RPC_SEARCH,
  SCRIPT_RPC_LIST,
  SCRIPT_RPC_STATE,
  SCRIPT_RPC_SCRATCH,
  SCRIPT_RPC_BLOB,
  SCRIPT_RPC_DELIVER,
  SCRIPT_RPC_LLM,
  SCRIPT_RPC_DECIDE,
  SCRIPT_RPC_CONTEXT,
  SCRIPT_RPC_NOW
])

export const buildScript = (
  userCode: string,
  {
    limits,
    argsJson,
    sdkJson,
    repl = false
  }: {
    readonly limits: {
      readonly maxAgents: number
      readonly launches: number
      readonly maxToolCalls: number
      readonly timeoutMs: number
    }
    readonly argsJson: string
    readonly sdkJson: string
    readonly repl?: boolean
  }
): string => `
    delete globalThis.tools;
    const __AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const __userCode = ${JSON.stringify(userCode)};
    const __reservedVars = new Set(${JSON.stringify([...RESERVED_REPL_NAMES])});
    const __describeVar = (value) => {
      if (value === null) return "null";
      if (value === undefined) return "undefined";
      if (typeof value === "function") return "function";
      if (typeof value === "string") return "string(" + value.length + " chars)";
      if (typeof value !== "object") return typeof value;
      if (Array.isArray(value)) return "Array(" + value.length + ")";
      if (value instanceof Map) return "Map(" + value.size + ")";
      if (value instanceof Set) return "Set(" + value.size + ")";
      if (value instanceof Date) return "Date";
      if (value instanceof RegExp) return "RegExp";
      try { return "Object(" + Object.keys(value).length + " keys)"; } catch (_) { return "Object"; }
    };
    const vars = () => {
      const out = {};
      for (const key of Object.keys(globalThis).sort()) {
        if (key.startsWith("__") || __reservedVars.has(key)) continue;
        out[key] = __describeVar(globalThis[key]);
      }
      return out;
    };
    __rpc.cell = {
      phase: undefined,
      phaseId: null,
      phaseCount: 0,
      logCount: 0,
      logsDone: false,
      toolCalls: 0,
      launches: ${limits.launches},
      batches: 0,
      limit: ${limits.maxAgents},
      maxToolCalls: ${limits.maxToolCalls},
      timeoutMs: ${limits.timeoutMs}
    };
    const __cell = () => __rpc.cell;
    const __maxItems = ${MAX_PARALLEL_ITEMS};
    const __maxBranchName = ${MAX_BRANCH_NAME};
    const args = Object.freeze(JSON.parse(${JSON.stringify(argsJson)}));
    const phase = (title) => {
      const value = String(title).trim();
      if (!value) throw new TypeError("phase title must not be empty");
      const cell = __cell();
      cell.phase = value;
      cell.phaseId = "phase:" + cell.phaseCount++;
      __rpc("${SCRIPT_RPC_PHASE}", { title: value, id: cell.phaseId }).catch(() => undefined);
    };
    const log = (message) => {
      const cell = __cell();
      if (cell.logsDone) return;
      const text = String(message).slice(0, ${LOG_MAX_LINE_CHARS});
      cell.logCount += 1;
      if (cell.logCount > ${LOG_MAX_LINES}) cell.logsDone = true;
      __rpc("${SCRIPT_RPC_LOG}", { message: text })
        .then((res) => { if (res && res.truncated) cell.logsDone = true; })
        .catch(() => undefined);
    };
    const __sdk = JSON.parse(${JSON.stringify(sdkJson)});
    const __sdkLookup = new Map();
    for (const [__ns, __entries] of Object.entries(__sdk)) {
      for (const [__key, __value] of Object.entries(__entries)) {
        if (typeof __value === "string") {
          __sdkLookup.set("arden." + __ns + "." + __key, __value);
          __sdkLookup.set(__ns + "." + __key, __value);
        } else {
          for (const [__fn, __canonical] of Object.entries(__value)) {
            __sdkLookup.set("arden." + __ns + "." + __key + "." + __fn, __canonical);
            __sdkLookup.set(__ns + "." + __key + "." + __fn, __canonical);
          }
        }
      }
    }
    const __resolveToolName = (name) => {
      const trimmed = String(name).trim();
      return __sdkLookup.get(trimmed) ?? trimmed;
    };
    const describe = (name) => __rpc("${SCRIPT_RPC_DESCRIBE}", { name: __resolveToolName(name) });
    const __show = (value) => {
      if (typeof value === "string") return value;
      if (typeof value === "function") return "[function " + (value.name || "anonymous") + "]";
      try { const json = JSON.stringify(value); if (json !== undefined) return json; } catch (_) {}
      try { return String(value); } catch (_) { return "[unprintable " + typeof value + "]"; }
    };
    const __consoleLog = (...items) => {
      log(items.map(__show).join(" "));
    };
    const console = Object.freeze({
      log: __consoleLog,
      info: __consoleLog,
      warn: __consoleLog,
      error: __consoleLog,
      debug: __consoleLog
    });
    const __hostError = (message) => Object.assign(new Error(), { message });
    const __toolsBase = Object.freeze({
      describe,
      search: (query = "", limit) =>
        __rpc("${SCRIPT_RPC_SEARCH}", limit === undefined ? { query: String(query) } : { query: String(query), limit }),
      list: (namespace) =>
        __rpc("${SCRIPT_RPC_LIST}", namespace === undefined ? {} : { namespace: String(namespace) }),
      call: async (name, callArgs = {}) => {
        if (typeof name !== "string") throw new TypeError("tools.call expects the tool name as a string, got " + __show(name).slice(0, 200));
        if (callArgs === null || typeof callArgs !== "object" || Array.isArray(callArgs)) {
          throw new TypeError("tools.call arguments for " + name + " must be an object, got " + __show(callArgs).slice(0, 200));
        }
        const cell = __cell();
        const response = await __rpc("${SCRIPT_RPC_TOOL}", {
          phase_id: cell.phaseId,
          name: __resolveToolName(name),
          args: callArgs,
          phase: cell.phase === undefined ? null : cell.phase
        });
        if (response && response.kind === "script_tool_result") {
          if (typeof response.toolCalls === "number") cell.toolCalls = response.toolCalls;
          if (response.status === "succeeded") return response.value;
          const error = __hostError(response.message);
          if (typeof response.preview === "string") error.preview = response.preview;
          throw error;
        }
        throw new Error("the tool returned an invalid host envelope");
      }
    });
    const tools = new Proxy(__toolsBase, {
      get(target, prop, receiver) {
        if (
          typeof prop !== "string" ||
          prop === "then" ||
          prop === "catch" ||
          prop === "finally" ||
          prop === "toJSON" ||
          prop in target ||
          prop in Object.prototype
        ) {
          return Reflect.get(target, prop, receiver);
        }
        return (callArgs = {}) => target.call(prop, callArgs);
      }
    });
    const __guarded = (label, target) => new Proxy(target, {
      get(object, prop, receiver) {
        if (typeof prop !== "string" || prop in object || prop === "then" || prop === "toJSON" || prop in Object.prototype) {
          return Reflect.get(object, prop, receiver);
        }
        const keys = Object.keys(object);
        const hint = keys.length > 0 && keys.length <= 20 ? " Available on " + label + ": " + keys.join(", ") + "." : "";
        throw new TypeError(label + "." + prop + " is not available in this run; see await tools.list()." + hint);
      }
    });
    const __sdkFn = (name) => (callArgs = {}) => __toolsBase.call(name, callArgs);
    const __sdkSpace = (label, entries, extra) => __guarded(label, Object.freeze({
      ...Object.fromEntries(Object.entries(entries).map(([key, value]) =>
        [key, typeof value === "string" ? __sdkFn(value) : __sdkSpace(label + "." + key, value, {})])),
      ...extra
    }));
    const __skillsApi = {
      list: (input = {}) => __toolsBase.call("skill_list", typeof input === "string" ? { group: input } : input),
      search: (query, limit) =>
        __toolsBase.call("skill_list", limit === undefined ? { query: String(query) } : { query: String(query), limit })
    };
    const __sdkTree = Object.fromEntries(Object.entries(__sdk).map(([key, value]) =>
      [key, __sdkSpace("arden." + key, value, key === "skills" && value.list === "skill_list" ? __skillsApi : {})]));
    const arden = __guarded("arden", Object.freeze(__sdkTree));
    const agent = async (prompt, options = {}) => {
      const cell = __cell();
      const request = {
        prompt: String(prompt),
        mode: options.mode === undefined ? "research" : options.mode,
        workingDirectory: options.working_directory,
        requiredTools: options.required_tools,
        model: options.model === undefined ? undefined : String(options.model),
        reasoningEffort: options.reasoning_effort === undefined ? undefined : String(options.reasoning_effort),
        label: options.label === undefined ? undefined : String(options.label),
        key: options.key === undefined ? undefined : String(options.key),
        phase: options.phase === undefined ? cell.phase : String(options.phase),
        phase_id: options.phase === undefined ? cell.phaseId : "override:" + String(options.phase),
        schema: options.schema,
        context: options.context
      };
      const response = await __rpc("${SCRIPT_RPC_AGENT}", request);
      if (!response || response.kind !== "script_agent_result") throw new Error("the agent returned an invalid host envelope");
      cell.launches = Math.max(cell.launches, response.launches);
      if (response.status === "succeeded") return response.value;
      const error = __hostError(response.error.message);
      error.code = response.error.code;
      error.retryable = response.error.retryable;
      throw error;
    };
    const __describe = (error) => {
      try {
        if (error !== null && typeof error === "object" && typeof error.message === "string") {
          const name = typeof error.name === "string" && error.name !== "" && error.name !== "Error" ? error.name + ": " : "";
          return name + error.message;
        }
        return "script threw " + __show(error);
      } catch (_) {
        return "script threw an unprintable error";
      }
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
    const budget = Object.freeze({
      get total() { return __cell().limit; },
      spent: () => __cell().launches,
      remaining: () => __cell().limit - __cell().launches,
      get maxToolCalls() { return __cell().maxToolCalls; },
      toolCallsSpent: () => __cell().toolCalls,
      toolCallsRemaining: () => Math.max(0, __cell().maxToolCalls - __cell().toolCalls),
      get timeoutMs() { return __cell().timeoutMs; },
      time: () => __rpc("${SCRIPT_RPC_BUDGET}", {})
    });
    const __stateCall = async (op, payload = {}) => {
      const response = await __rpc("${SCRIPT_RPC_STATE}", { op, ...payload });
      if (response && response.kind === "script_state_result") {
        if (response.status === "succeeded") return response.value;
        throw __hostError(response.message);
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
    const __scratchCall = async (op, payload = {}) => {
      const response = await __rpc("${SCRIPT_RPC_SCRATCH}", { op, ...payload });
      if (response && response.kind === "script_scratch_result") {
        if (response.status === "succeeded") return response.value;
        throw __hostError(response.message);
      }
      throw new Error("scratch returned an invalid host envelope");
    };
    const scratch = Object.freeze({
      get: (key) => __scratchCall("get", { key: String(key) }),
      put: (key, value) => __scratchCall("put", { key: String(key), value: value === undefined ? null : value }),
      delete: (key) => __scratchCall("delete", { key: String(key) }),
      list: (prefix) => __scratchCall("list", prefix === undefined ? {} : { prefix: String(prefix) })
    });
    const __freeze = (value) => {
      if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
        for (const key of Object.keys(value)) __freeze(value[key]);
        Object.freeze(value);
      }
      return value;
    };
    const __rlmCall = async (rpc, payload, api) => {
      const response = await __rpc(rpc, payload);
      if (response && response.kind === "script_rlm_result") {
        if (response.status === "succeeded") return __freeze(response.value);
        throw __hostError(response.message);
      }
      throw new Error(api + " returned an invalid host envelope");
    };
    const blob = Object.freeze({
      info: (ref) => __rlmCall("${SCRIPT_RPC_BLOB}", { op: "info", ref: String(ref) }, "blob.info"),
      read: (ref, options = {}) =>
        __rlmCall("${SCRIPT_RPC_BLOB}", { op: "read", ref: String(ref), offset: options.offset, limit: options.limit }, "blob.read"),
      lines: (ref, fromLine, count) =>
        __rlmCall("${SCRIPT_RPC_BLOB}", { op: "lines", ref: String(ref), from: fromLine, count }, "blob.lines"),
      grep: (ref, pattern, options = {}) =>
        __rlmCall("${SCRIPT_RPC_BLOB}", { op: "grep", ref: String(ref), pattern: String(pattern), limit: options.limit, ignoreCase: options.ignoreCase === true }, "blob.grep")
    });
    const deliver = (input, options = {}) =>
      __rlmCall("${SCRIPT_RPC_DELIVER}", {
        value: input === undefined ? null : input,
        title: options.title === undefined ? undefined : String(options.title),
        mime: options.mime === undefined ? undefined : String(options.mime)
      }, "deliver");
    const __plainOptions = (options, api) => {
      if (options === undefined || options === null) return {};
      if (typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError(api + " options must be an object");
      }
      return options;
    };
    const __subcallBatch = async (api, items, options, runItem) => {
      if (!Array.isArray(items)) throw new TypeError(api + " expects an array of items");
      if (items.length > __maxItems) throw new RangeError(api + " accepts at most " + __maxItems + " items");
      const opts = __plainOptions(options, api);
      for (const key of Object.keys(opts)) {
        if (key !== "concurrency") {
          throw new TypeError(api + ' does not accept option "' + key + '"');
        }
      }
      const limit = Math.max(1, Math.min(${DEFAULT_MAX_SUBCALL_CONCURRENCY}, Math.trunc(Number(opts.concurrency ?? ${DEFAULT_MAX_SUBCALL_CONCURRENCY})) || 1));
      const results = new Array(items.length);
      let next = 0;
      const worker = async () => {
        while (next < items.length) {
          const index = next++;
          try {
            const item = items[index];
            if (item === null || typeof item !== "object" || Array.isArray(item)) {
              throw new TypeError(api + " items must be objects");
            }
            results[index] = { status: "${SCRIPT_ENVELOPE_STATUS.succeeded}", value: await runItem(item) };
          } catch (error) {
            results[index] = { status: "${SCRIPT_ENVELOPE_STATUS.failed}", error: { message: __describe(error).slice(0, 2000) } };
          }
        }
      };
      const cell = __cell();
      cell.batches++;
      try {
        await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
        return __freeze(results);
      } finally {
        cell.batches--;
      }
    };
    const llm = (prompt, options) => {
      const opts = __plainOptions(options, "llm");
      return __rlmCall("${SCRIPT_RPC_LLM}", {
        ...opts,
        prompt: prompt === undefined || prompt === null ? "" : String(prompt)
      }, "llm");
    };
    const llmBatch = (items, options) =>
      __subcallBatch("llmBatch", items, options, (item) => llm(item.prompt, item));
    const decide = (question, options) => {
      const opts = __plainOptions(options, "decide");
      return __rlmCall("${SCRIPT_RPC_DECIDE}", {
        ...opts,
        question: question === undefined || question === null ? "" : String(question)
      }, "decide");
    };
    const decideBatch = (items, options) =>
      __subcallBatch("decideBatch", items, options, (item) => decide(item.question, item));
    const __ctxCall = (op, payload) => __rlmCall("${SCRIPT_RPC_CONTEXT}", { op, ...payload }, "ctx." + op);
    const ctx = Object.freeze({
      list: () => __ctxCall("list", {}),
      pin: (ref, options = {}) =>
        __ctxCall("pin", { ref: String(ref), offset: options.offset, limit: options.limit, label: options.label === undefined ? undefined : String(options.label) }),
      unpin: (target) => __ctxCall("unpin", { target: String(target) }),
      drop: (blockId) => __ctxCall("drop", { blockId }),
      collapse: (blockIds, summary) =>
        __ctxCall("collapse", { blockIds: Array.isArray(blockIds) ? blockIds.map(String) : blockIds, summary: summary === undefined ? undefined : String(summary) }),
      flush: () => __ctxCall("flush", {}),
      setMode: (mode) => __ctxCall("mode", { mode: String(mode) })
    });
    const __durableCall = async (rpc, payload, api) => {
      const response = await __rpc(rpc, { ...payload, batchPending: __cell().batches > 0 });
      if (response && response.kind === "script_durable_result") {
        if (response.status === "succeeded") return __freeze(response.value);
        throw __hostError(response.message);
      }
      throw new Error(api + " returned an invalid host envelope");
    };
    const __instant = (value) => value instanceof Date ? value.getTime() : value;
    const now = () => __durableCall("${SCRIPT_RPC_NOW}", {}, "now");
    const sleepUntil = (at) => __durableCall("${SCRIPT_RPC_WAIT}", { kind: "sleep", at: __instant(at) }, "sleepUntil");
    const waitForEvent = (filter, options = {}) =>
      __durableCall("${SCRIPT_RPC_WAIT}", {
        kind: "event",
        filter: filter === undefined ? null : filter,
        until: options.until === undefined ? null : __instant(options.until)
      }, "waitForEvent");
    const continueAsNew = (input = {}) => __durableCall("${SCRIPT_RPC_CONTINUE}", { input }, "continueAsNew");
    const scripts = Object.freeze({
      run: async (ref, callArgs = {}) => {
        if (typeof ref !== "string" || !ref.trim()) throw new TypeError("scripts.run expects a saved script slug (like 'job-radar' or 'job-radar@v2')");
        if (callArgs === null || typeof callArgs !== "object" || Array.isArray(callArgs)) {
          throw new TypeError("scripts.run arguments for " + ref + " must be an object");
        }
        const cell = __cell();
        const response = await __rpc("${SCRIPT_RPC_SUBSCRIPT}", { ref: ref.trim(), args: callArgs });
        if (response && response.kind === "script_subscript_result") {
          cell.launches = Math.max(cell.launches, response.launches);
          if (response.status === "succeeded") return response.value;
          throw __hostError(response.message);
        }
        throw new Error("scripts.run returned an invalid host envelope");
      }
    });
    Object.assign(globalThis, {
      arden,
      tools,
      describe,
      agent,
      parallel,
      pipeline,
      phase,
      log,
      console,
      args,
      budget,
      state,
      scratch,
      scripts,
      blob,
      deliver,
      llm,
      llmBatch,
      decide,
      decideBatch,
      ctx,
      now,
      sleepUntil,
      waitForEvent,
      continueAsNew,
      vars
    });
    try {
      const __userFn = ${
        repl
          ? `new __AsyncFunction("__ardenReplGlobal", "__ardenDefineProperty", "__ardenTopLevel", ${JSON.stringify('"use strict";\n')} + __userCode)`
          : `new __AsyncFunction(${JSON.stringify('"use strict";\n')} + __userCode)`
      };
      const __value = ${
        repl
          ? "await __userFn(globalThis, Object.defineProperty, globalThis.__ardenTopLevel)"
          : "await __userFn()"
      };
      const __normalized = __value === undefined ? null : __value;
      const __serialized = JSON.stringify(__normalized);
      if (__serialized === undefined) {
        throw new TypeError("Code Mode result must be JSON-serializable (got " + typeof __value + ")");
      }
      return { status: "${SCRIPT_ENVELOPE_STATUS.succeeded}", value: JSON.parse(__serialized) };
    } catch (error) {
      return {
        status: "${SCRIPT_ENVELOPE_STATUS.failed}",
        error: {
          code: error && typeof error.code === "string" ? error.code : "coordinator_failed",
          message: __describe(error).slice(0, 2000),
          retryable: Boolean(error && error.retryable === true),
          ...(__lineOf(error) === undefined ? {} : { line: __lineOf(error) }),
          ...(error && typeof error.preview === "string" ? { preview: error.preview.slice(0, 300) } : {})
        }
      };
    }
  `
