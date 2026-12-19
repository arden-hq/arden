import { parseJsonText, parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { formatBytes } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { after, type Timer } from "@arden-hq/std/timer"
import { Predicate, Schema } from "effect"
import { getQuickJS, type QuickJSDeferredPromise, type QuickJSHandle } from "quickjs-emscripten"
import { isJsonObject } from "../../persistence/json.js"
import { currentMillis } from "../../runtime/clock.js"
import { makeAbortableSemaphore } from "./concurrency.js"
import { stripScriptTypeScript } from "./ts-strip.js"

const MEGABYTE = 1024 * 1024
const MIN_MEMORY_LIMIT_BYTES = 16 * MEGABYTE
const SINGLE_RESULT_MEMORY_LIMIT_BYTES = 64 * MEGABYTE
const MEMORY_LIMIT_BYTES = 256 * MEGABYTE
const SHARED_HEAP_BUDGET_BYTES = 1024 * MEGABYTE
const VALIDATION_MEMORY_LIMIT_BYTES = 8 * MEGABYTE
const VALIDATION_TIMEOUT_MS = 2_000
const STACK_LIMIT_BYTES = MEGABYTE
const DRAIN_BUDGET_MS = 50
const DEFAULT_MAX_SYNC_SLICE_MS = 2_000
const DEFAULT_MAX_TOTAL_CPU_MS = 15_000
const DEFAULT_MAX_CONTROL_CALLS = 10_000
const DEFAULT_MAX_CONTROL_CONCURRENCY = 16
const CPU_LIMIT_MESSAGE = "Code Mode exceeded CPU limit (tight synchronous loop)"

let liveRuntimes = 0

export const CODE_MODE_RUNTIME_NAME = "Code Mode"

type CodeModeFailure = "cancelled" | "timed_out" | "cpu_limit" | "limit_exceeded" | "runtime"
type CodeModeInterrupt = "aborted" | "timed_out" | "cpu_limit" | "sticky_limit"

export type CodeModeOutcome =
  | {
      readonly status: "completed"
      readonly value: Schema.Json
      readonly calls: ReadonlyArray<string>
    }
  | {
      readonly status: "failed"
      readonly error: string
      readonly reason: CodeModeFailure
      readonly calls: ReadonlyArray<string>
    }

type CodeModeProgram =
  | { readonly code: string; readonly harness?: undefined }
  | { readonly harness: string; readonly code?: undefined }

export type CodeModeOptions = CodeModeProgram & {
  readonly signal: AbortSignal
  readonly call: (request: {
    readonly index: number
    readonly name: string
    readonly args: Readonly<Record<string, Schema.Json>>
    readonly signal: AbortSignal
    readonly outstanding: number
  }) => Promise<Schema.Json>
  readonly isControlCall?: (name: string) => boolean
  readonly isBoundedControlCall?: (name: string) => boolean
  readonly maxControlCalls?: number
  readonly maxControlConcurrency?: number
  readonly timeoutMs?: number
  readonly maxSyncSliceMs?: number
  readonly maxTotalCpuMs?: number
  readonly maxCalls?: number
  readonly maxConcurrency?: number
  readonly maxOutputBytes?: number
  readonly runtimeName?: string
  readonly nowMs?: number
}

type HostEnvelope = {
  readonly ok: boolean
  readonly result?: Schema.Json
  readonly error?: { readonly message: string }
}

type ResultHandles =
  | { readonly value: QuickJSHandle; readonly error: undefined }
  | { readonly value?: undefined; readonly error: QuickJSHandle }

const failureReason = (interrupted: CodeModeInterrupt | undefined): CodeModeFailure => {
  switch (interrupted) {
    case "aborted":
      return "cancelled"
    case "timed_out":
    case "cpu_limit":
      return interrupted
    case "sticky_limit":
      return "limit_exceeded"
    case undefined:
      return "runtime"
  }
}

const safeJson = (value: unknown): string => {
  const json = JSON.stringify(value)
  if (json === undefined) throw new Error("Code Mode values must be JSON-serializable")
  return json
}

const guestErrorMessage = (dumped: unknown): string => {
  if (Predicate.hasProperty(dumped, "message") && Predicate.isString(dumped.message)) {
    return Predicate.hasProperty(dumped, "name") && Predicate.isString(dumped.name)
      ? `${dumped.name}: ${dumped.message}`
      : dumped.message
  }
  return JSON.stringify(dumped) ?? String(dumped)
}

export const readableRuntimeError = (message: string): string =>
  /^(?:InternalError: )?(?:out of memory|string too long)$/i.test(message.trim())
    ? "Result too large: the script ran out of memory. Fetch or read less data, narrow it before parsing, or process it in pieces."
    : message

const isGuestEnvelope = Schema.is(
  Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), value: Schema.optionalKey(Schema.Json) }),
    Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.optionalKey(Schema.Struct({ message: Schema.optionalKey(Schema.String) }))
    })
  ])
)

const interruptedMessage = (
  interrupted: CodeModeInterrupt | undefined,
  fallback: string,
  timeoutMs: number,
  stickyLimitError: string | undefined
): string => {
  switch (interrupted) {
    case "aborted":
      return "Code Mode was cancelled"
    case "timed_out":
      return `Code Mode timed out after ${timeoutMs}ms`
    case "cpu_limit":
      return CPU_LIMIT_MESSAGE
    case "sticky_limit":
      return stickyLimitError ?? fallback
    case undefined:
      return fallback
  }
}

const userProgram = (code: string): string => `
  (async () => {
    try {
      const __AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const __run = new __AsyncFunction(${JSON.stringify('"use strict";\n')} + ${JSON.stringify(code)});
      const value = await __run();
      if (JSON.stringify(value) === undefined) throw new TypeError("Code Mode result must be JSON-serializable");
      return JSON.stringify({ ok: true, value });
    } catch (error) {
      const isSyntax = error && error.name === "SyntaxError" && typeof error.message === "string";
      const message = isSyntax
        ? "SyntaxError: " + error.message
        : (error && typeof error.message === "string"
            ? error.message
            : (typeof error === "object" && error !== null ? JSON.stringify(error) : String(error)));
      return JSON.stringify({ ok: false, error: { message } });
    }
  })()
`

const harnessProgram = (harness: string): string => `
  (async () => {
    try {
      const value = await (async () => { "use strict"; ${harness}\n })();
      if (JSON.stringify(value) === undefined) throw new TypeError("Code Mode result must be JSON-serializable");
      return JSON.stringify({ ok: true, value });
    } catch (error) {
      return JSON.stringify({
        ok: false,
        error: {
          message: error && typeof error.message === "string"
            ? error.message
            : (typeof error === "object" && error !== null ? JSON.stringify(error) : String(error))
        }
      });
    }
  })()
`

const GUEST_BOOTSTRAP = `
(() => {
  const call = globalThis.__ardenCall;
  const parseUrl = globalThis.__ardenParseUrl;
  const nowMs = globalThis.__ardenNowMs;
  delete globalThis.__ardenCall;
  delete globalThis.__ardenParseUrl;
  delete globalThis.__ardenNowMs;
  Object.defineProperty(globalThis, "tools", {
    value: Object.freeze({
      call: async (name, args = {}) => {
        let encoded;
        try { encoded = JSON.stringify(args); }
        catch { throw new TypeError("Tool arguments must be JSON-serializable"); }
        if (encoded === undefined) throw new TypeError("Tool arguments must be JSON-serializable");
        const response = JSON.parse(await call(String(name), encoded));
        if (response.ok) return response.result;
        throw new Error(response.error?.message || "Tool call failed");
      }
    }),
    configurable: true,
    writable: true,
    enumerable: true
  });
  const form = (t) => encodeURIComponent(t).replace(/%20/g, "+").replace(/[!'()~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const dec = (s) => { try { return decodeURIComponent(s.replace(/\\+/g, " ")); } catch { return s; } };
  class URLSearchParams {
    #p = [];
    constructor(init = "") {
      if (typeof init === "object" && init !== null) {
        const es = typeof init[Symbol.iterator] === "function" ? [...init] : Object.entries(init);
        this.#p = es.map(([k, v]) => [String(k), String(v)]);
      } else {
        for (const part of String(init).replace(/^\\?/, "").split("&")) {
          if (!part) continue;
          const at = part.indexOf("=");
          this.#p.push(at === -1 ? [dec(part), ""] : [dec(part.slice(0, at)), dec(part.slice(at + 1))]);
        }
      }
    }
    get size() { return this.#p.length; }
    get(n) { const h = this.#p.find(([k]) => k === n); return h ? h[1] : null; }
    getAll(n) { return this.#p.filter(([k]) => k === n).map(([, v]) => v); }
    has(n) { return this.#p.some(([k]) => k === n); }
    append(n, v) { this.#p.push([String(n), String(v)]); }
    set(n, v) {
      const i = this.#p.findIndex(([k]) => k === n);
      if (i === -1) return this.append(n, v);
      this.#p[i][1] = String(v);
      this.#p = this.#p.filter(([k], idx) => k !== n || idx === i);
    }
    delete(n) { this.#p = this.#p.filter(([k]) => k !== n); }
    keys() { return this.#p.map(([k]) => k)[Symbol.iterator](); }
    values() { return this.#p.map(([, v]) => v)[Symbol.iterator](); }
    entries() { return this.#p.map(([k, v]) => [k, v])[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    forEach(fn) { for (const [k, v] of this.#p) fn(v, k, this); }
    toString() { return this.#p.map(([k, v]) => form(k) + "=" + form(v)).join("&"); }
  }
  class URL {
    #raw; #base; #origin; #prefix;
    constructor(input, base) {
      const json = parseUrl(String(input), base === undefined ? "" : String(base));
      if (!json) throw new TypeError("Invalid URL: " + String(input).slice(0, 200));
      const p = JSON.parse(json);
      this.protocol = p[0]; this.username = p[1]; this.password = p[2];
      this.hostname = p[3]; this.port = p[4]; this.pathname = p[5];
      this.#raw = p[6]; this.hash = p[7]; this.#origin = p[8]; this.#prefix = p[9];
      this.searchParams = new URLSearchParams(this.#raw);
      this.#base = this.searchParams.toString();
    }
    get search() { const s = this.searchParams.toString(); return s === this.#base ? this.#raw : s ? "?" + s : ""; }
    get host() { return this.port ? this.hostname + ":" + this.port : this.hostname; }
    get origin() { return this.#origin; }
    get href() { return this.#prefix + this.pathname + this.search + this.hash; }
    toString() { return this.href; }
    toJSON() { return this.href; }
  }
  globalThis.URL = URL;
  globalThis.URLSearchParams = URLSearchParams;
  globalThis.console = undefined;
  const NativeDate = globalThis.Date;
  const nativeProto = NativeDate.prototype;
  const utcDateSlice = (date) => {
    const text = nativeProto.toUTCString.call(date);
    return text === "Invalid Date" ? text : text.slice(0, 16);
  };
  const utcTimeSlice = (date) => {
    const text = nativeProto.toUTCString.call(date);
    return text === "Invalid Date" ? text : text.slice(17);
  };
  Object.defineProperties(nativeProto, {
    getTimezoneOffset: { value: () => 0, writable: true, configurable: true },
    getFullYear: { value: nativeProto.getUTCFullYear, writable: true, configurable: true },
    getMonth: { value: nativeProto.getUTCMonth, writable: true, configurable: true },
    getDate: { value: nativeProto.getUTCDate, writable: true, configurable: true },
    getDay: { value: nativeProto.getUTCDay, writable: true, configurable: true },
    getHours: { value: nativeProto.getUTCHours, writable: true, configurable: true },
    getMinutes: { value: nativeProto.getUTCMinutes, writable: true, configurable: true },
    getSeconds: { value: nativeProto.getUTCSeconds, writable: true, configurable: true },
    getMilliseconds: { value: nativeProto.getUTCMilliseconds, writable: true, configurable: true },
    setFullYear: { value: nativeProto.setUTCFullYear, writable: true, configurable: true },
    setMonth: { value: nativeProto.setUTCMonth, writable: true, configurable: true },
    setDate: { value: nativeProto.setUTCDate, writable: true, configurable: true },
    setHours: { value: nativeProto.setUTCHours, writable: true, configurable: true },
    setMinutes: { value: nativeProto.setUTCMinutes, writable: true, configurable: true },
    setSeconds: { value: nativeProto.setUTCSeconds, writable: true, configurable: true },
    setMilliseconds: { value: nativeProto.setUTCMilliseconds, writable: true, configurable: true },
    toString: { value: nativeProto.toUTCString, writable: true, configurable: true },
    toDateString: { value: function () { return utcDateSlice(this); }, writable: true, configurable: true },
    toTimeString: { value: function () { return utcTimeSlice(this); }, writable: true, configurable: true },
    toLocaleString: { value: nativeProto.toUTCString, writable: true, configurable: true },
    toLocaleDateString: { value: function () { return utcDateSlice(this); }, writable: true, configurable: true },
    toLocaleTimeString: { value: function () { return utcTimeSlice(this); }, writable: true, configurable: true }
  });
  function DeterministicDate(...dateArgs) {
    if (!new.target) return new NativeDate(nowMs).toUTCString();
    const resolved =
      dateArgs.length === 0
        ? [nowMs]
        : dateArgs.length === 1
          ? [dateArgs[0]]
          : [NativeDate.UTC(...dateArgs)];
    return Reflect.construct(NativeDate, resolved, new.target);
  }
  DeterministicDate.prototype = nativeProto;
  Object.defineProperty(nativeProto, "constructor", {
    value: DeterministicDate,
    writable: true,
    configurable: true
  });
  DeterministicDate.now = () => nowMs;
  DeterministicDate.parse = NativeDate.parse;
  DeterministicDate.UTC = NativeDate.UTC;
  Object.defineProperty(DeterministicDate, "name", { value: "Date" });
  Object.defineProperty(DeterministicDate, "length", { value: 7 });
  globalThis.Date = DeterministicDate;
  Math.random = undefined;
})()
`

async function parseQuickJsAsyncBody(code: string): Promise<string | undefined> {
  const quickJs = await getQuickJS()
  const runtime = quickJs.newRuntime()
  const context = runtime.newContext()
  try {
    runtime.setMemoryLimit(VALIDATION_MEMORY_LIMIT_BYTES)
    runtime.setMaxStackSize(STACK_LIMIT_BYTES)
    const deadline = performance.now() + VALIDATION_TIMEOUT_MS
    let timedOut = false
    runtime.setInterruptHandler(() => {
      if (performance.now() >= deadline) {
        timedOut = true
        return true
      }
      return false
    })
    const checkSource = `(() => {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      new AsyncFunction(${JSON.stringify('"use strict";\n')} + ${JSON.stringify(code)});
    })()`
    const evaluated = context.evalCode(checkSource, "validate.js")
    if (evaluated.error !== undefined) {
      const message = guestErrorMessage(context.dump(evaluated.error))
      evaluated.error.dispose()
      return timedOut ? CPU_LIMIT_MESSAGE : readableRuntimeError(message)
    }
    evaluated.value.dispose()
    return undefined
  } finally {
    runtime.removeInterruptHandler()
    context.dispose()
    runtime.dispose()
  }
}

export async function prepareQuickJsAsyncBody(
  code: string
): Promise<
  { readonly ok: true; readonly code: string } | { readonly ok: false; readonly message: string }
> {
  const jsError = await parseQuickJsAsyncBody(code)
  if (jsError === undefined) return { ok: true, code }
  const stripped = stripScriptTypeScript(code)
  if (!stripped.ok) return { ok: false, message: stripped.message }
  const strippedError = await parseQuickJsAsyncBody(stripped.code)
  if (strippedError !== undefined) return { ok: false, message: strippedError }
  return { ok: true, code: stripped.code }
}

export async function validateQuickJsAsyncBody(code: string): Promise<string | undefined> {
  const prepared = await prepareQuickJsAsyncBody(code)
  return prepared.ok ? undefined : prepared.message
}

export async function executeCodeMode(options: CodeModeOptions): Promise<CodeModeOutcome> {
  const runtimeName = options.runtimeName ?? CODE_MODE_RUNTIME_NAME
  const timeoutMs = options.timeoutMs ?? 30_000
  const maxSyncSliceMs = options.maxSyncSliceMs ?? DEFAULT_MAX_SYNC_SLICE_MS
  const maxTotalCpuMs = options.maxTotalCpuMs ?? DEFAULT_MAX_TOTAL_CPU_MS
  const maxCalls = options.maxCalls ?? 12
  const maxControlCalls = options.maxControlCalls ?? DEFAULT_MAX_CONTROL_CALLS
  const maxControlConcurrency = Math.max(
    1,
    options.maxControlConcurrency ?? DEFAULT_MAX_CONTROL_CONCURRENCY
  )
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? 4)
  const maxOutputBytes = options.maxOutputBytes ?? MEGABYTE
  const isControlCall = options.isControlCall ?? (() => false)
  const isBoundedControlCall = options.isBoundedControlCall ?? isControlCall
  const deadline = performance.now() + timeoutMs
  const calls: string[] = []
  let callIndex = 0
  let controlCallCount = 0
  let finished = false
  let stickyLimitError: string | undefined
  let interrupted: CodeModeInterrupt | undefined
  let sliceStartedAt: number | undefined
  let cumulativeCpuMs = 0

  const failed = (error: string, reason: CodeModeFailure = "runtime"): CodeModeOutcome => ({
    status: "failed",
    error: readableRuntimeError(error),
    reason,
    calls
  })
  const errEnv = (message: string): string =>
    safeJson({ ok: false, error: { message } } satisfies HostEnvelope)

  let strippedCode: string | undefined
  if (options.code !== undefined) {
    const prepared = await prepareQuickJsAsyncBody(options.code)
    if (!prepared.ok) return failed(prepared.message, "runtime")
    strippedCode = prepared.code
  }

  const quickJs = await getQuickJS()

  const internalHalt = new AbortController()
  const effectiveSignal = AbortSignal.any([options.signal, internalHalt.signal])
  const callSemaphore = makeAbortableSemaphore(maxConcurrency)
  const controlSemaphore = makeAbortableSemaphore(maxControlConcurrency)
  let outstandingCalls = 0
  const interruptSignal = Promise.withResolvers<CodeModeInterrupt>()
  let interruptSignaled = false
  const signalInterrupt = (reason: CodeModeInterrupt): void => {
    if (interruptSignaled) return
    interruptSignaled = true
    interruptSignal.resolve(reason)
  }
  const tripStickyLimit = (message: string): void => {
    if (stickyLimitError !== undefined) return
    stickyLimitError = message
    interrupted = "sticky_limit"
    internalHalt.abort(new Error(message))
    signalInterrupt("sticky_limit")
  }

  const encodeResult = (result: Schema.Json): string => {
    const json = safeJson({ ok: true, result } satisfies HostEnvelope)
    const jsonBytes = Buffer.byteLength(json, "utf8")
    if (jsonBytes > SINGLE_RESULT_MEMORY_LIMIT_BYTES) {
      throw new Error(
        `Result too large: a tool returned ${formatBytes(jsonBytes)}, more than the ${formatBytes(SINGLE_RESULT_MEMORY_LIMIT_BYTES)} a script can hold. Ask for less data.`
      )
    }
    return json
  }

  const hostCall = async (name: string, argsJson: string): Promise<string> => {
    if (stickyLimitError !== undefined) return errEnv(stickyLimitError)
    const args = parseJsonTextOrUndefined(argsJson)
    if (args === undefined) return errEnv("Tool arguments must be valid JSON")
    if (!isJsonObject(args)) return errEnv("Tool arguments must be a JSON object")
    if (isControlCall(name)) {
      const controlIndex = controlCallCount
      controlCallCount += 1
      if (controlCallCount > maxControlCalls) {
        const message = `${runtimeName} exceeded internal control call limit (${maxControlCalls})`
        tripStickyLimit(message)
        return errEnv(message)
      }
      let releaseControlSlot: (() => void) | undefined
      try {
        if (isBoundedControlCall(name))
          releaseControlSlot = await controlSemaphore.acquire(effectiveSignal)
        const result = await options.call({
          index: controlIndex,
          name,
          args,
          signal: effectiveSignal,
          outstanding: outstandingCalls
        })
        return encodeResult(result)
      } catch (cause) {
        return errEnv(errorMessage(cause, guestErrorMessage(cause)))
      } finally {
        releaseControlSlot?.()
      }
    }
    const index = callIndex++
    if (index >= maxCalls) {
      const message =
        runtimeName === CODE_MODE_RUNTIME_NAME
          ? `Code Mode allows at most ${maxCalls} tool calls`
          : `${runtimeName} allows at most ${maxCalls} calls`
      tripStickyLimit(message)
      return errEnv(message)
    }
    calls.push(name)
    outstandingCalls += 1
    let releaseCallSlot: (() => void) | undefined
    try {
      releaseCallSlot = await callSemaphore.acquire(effectiveSignal)
      const result = await options.call({
        index,
        name,
        args,
        signal: effectiveSignal,
        outstanding: outstandingCalls
      })
      return encodeResult(result)
    } catch (cause) {
      return errEnv(errorMessage(cause, guestErrorMessage(cause)))
    } finally {
      outstandingCalls -= 1
      releaseCallSlot?.()
    }
  }

  liveRuntimes += 1
  const runtime = quickJs.newRuntime()
  runtime.setMemoryLimit(
    Math.max(
      MIN_MEMORY_LIMIT_BYTES,
      Math.min(MEMORY_LIMIT_BYTES, Math.floor(SHARED_HEAP_BUDGET_BYTES / liveRuntimes))
    )
  )
  runtime.setMaxStackSize(STACK_LIMIT_BYTES)
  const context = runtime.newContext()
  const deferreds = new Set<QuickJSDeferredPromise>()
  let abandoned: ResultHandles | undefined

  const runSync = <T>(step: () => T): T => {
    sliceStartedAt = performance.now()
    try {
      return step()
    } finally {
      if (sliceStartedAt !== undefined) {
        cumulativeCpuMs += Math.max(0, performance.now() - sliceStartedAt)
        sliceStartedAt = undefined
      }
    }
  }

  const pumpJobs = (): void => {
    if (finished || interrupted !== undefined || stickyLimitError !== undefined) return
    const jobs = runSync(() => runtime.executePendingJobs())
    jobs.error?.dispose()
    if (stickyLimitError !== undefined) signalInterrupt("sticky_limit")
    else if (interrupted !== undefined) signalInterrupt(interrupted)
  }

  runtime.setInterruptHandler(() => {
    if (stickyLimitError !== undefined) {
      interrupted = "sticky_limit"
      return true
    }
    if (options.signal.aborted) {
      interrupted = "aborted"
      return true
    }
    const now = performance.now()
    if (now >= deadline) {
      interrupted = "timed_out"
      return true
    }
    if (sliceStartedAt !== undefined) {
      const sliceElapsed = Math.max(0, now - sliceStartedAt)
      if (sliceElapsed >= maxSyncSliceMs || cumulativeCpuMs + sliceElapsed >= maxTotalCpuMs) {
        interrupted = "cpu_limit"
        return true
      }
    }
    return false
  })

  let timer: Timer | undefined
  let abortListener: (() => void) | undefined
  let disposed = false
  try {
    const rpc = context.newFunction("__ardenCall", (nameHandle, argsHandle) => {
      if (finished || stickyLimitError !== undefined || interrupted !== undefined) {
        return context.undefined
      }
      const deferred = context.newPromise()
      deferreds.add(deferred)
      void hostCall(context.getString(nameHandle), context.getString(argsHandle)).then((json) => {
        if (finished) return
        const settle = (text: string): void => {
          const handle = context.newString(text)
          try {
            deferred.resolve(handle)
          } finally {
            handle.dispose()
          }
        }
        try {
          settle(json)
        } catch {
          try {
            settle(errEnv("out of memory"))
          } catch {}
        }
        deferreds.delete(deferred)
        deferred.dispose()
      })
      void deferred.settled.then(pumpJobs)
      return deferred.handle
    })
    context.setProp(context.global, "__ardenCall", rpc)
    rpc.dispose()

    const parseUrlFn = context.newFunction("__ardenParseUrl", (inputHandle, baseHandle) => {
      try {
        const rawBase = context.getString(baseHandle)
        const u = new URL(context.getString(inputHandle), rawBase === "" ? undefined : rawBase)
        const tailLen = u.pathname.length + u.search.length + u.hash.length
        const prefix = u.href.slice(0, u.href.length - tailLen)
        return context.newString(
          JSON.stringify([
            u.protocol,
            u.username,
            u.password,
            u.hostname,
            u.port,
            u.pathname,
            u.search,
            u.hash,
            u.origin,
            prefix
          ])
        )
      } catch {
        return context.newString("")
      }
    })
    context.setProp(context.global, "__ardenParseUrl", parseUrlFn)
    parseUrlFn.dispose()

    const nowMs =
      typeof options.nowMs === "number" && Number.isFinite(options.nowMs)
        ? options.nowMs
        : currentMillis()
    const nowHandle = context.newNumber(nowMs)
    context.setProp(context.global, "__ardenNowMs", nowHandle)
    nowHandle.dispose()

    const bootstrap = runSync(() => context.evalCode(GUEST_BOOTSTRAP, "bootstrap.js"))
    if (bootstrap.error !== undefined) {
      const message = guestErrorMessage(context.dump(bootstrap.error))
      bootstrap.error.dispose()
      return failed(
        interruptedMessage(interrupted, message, timeoutMs, stickyLimitError),
        failureReason(interrupted)
      )
    }
    bootstrap.value.dispose()

    const evaluated = runSync(() =>
      options.harness !== undefined
        ? context.evalCode(harnessProgram(options.harness), "script-harness.js")
        : context.evalCode(userProgram(strippedCode ?? ""), "arden-runtime.js")
    )
    if (evaluated.error !== undefined) {
      const message = interruptedMessage(
        interrupted,
        guestErrorMessage(context.dump(evaluated.error)),
        timeoutMs,
        stickyLimitError
      )
      evaluated.error.dispose()
      return failed(message, failureReason(interrupted))
    }

    const guestPromise = context.resolvePromise(evaluated.value)
    evaluated.value.dispose()
    const disposeResult = (result: ResultHandles | undefined): void => {
      if (result === undefined) return
      if (result.value !== undefined) result.value.dispose()
      if (result.error !== undefined) result.error.dispose()
    }
    void guestPromise.then((result) => {
      if (disposed) return
      if (finished) disposeResult(result)
      else abandoned = result
    })
    pumpJobs()

    if (stickyLimitError !== undefined) {
      return failed(stickyLimitError, "limit_exceeded")
    }
    if (interrupted !== undefined) {
      return failed(
        interruptedMessage(interrupted, "Code Mode failed", timeoutMs, stickyLimitError),
        failureReason(interrupted)
      )
    }

    const timeout = new Promise<"timed_out">((resolve) => {
      timer = after(Math.max(0, deadline - performance.now()), () => resolve("timed_out"))
    })
    const aborted = new Promise<"aborted">((resolve) => {
      if (options.signal.aborted) {
        resolve("aborted")
        return
      }
      abortListener = () => resolve("aborted")
      options.signal.addEventListener("abort", abortListener, { once: true })
    })
    const outcome = await Promise.race([
      guestPromise.then((result) => ({ status: "settled" as const, result })),
      timeout.then((status) => ({ status, result: undefined })),
      aborted.then((status) => ({ status, result: undefined })),
      interruptSignal.promise.then((status) => ({ status, result: undefined }))
    ])
    if (outcome.status !== "settled") {
      return failed(
        interruptedMessage(outcome.status, "Code Mode failed", timeoutMs, stickyLimitError),
        failureReason(outcome.status)
      )
    }

    abandoned = undefined
    if (stickyLimitError !== undefined) {
      disposeResult(outcome.result)
      return failed(stickyLimitError, "limit_exceeded")
    }
    if (interrupted !== undefined) {
      disposeResult(outcome.result)
      return failed(
        interruptedMessage(interrupted, "Code Mode failed", timeoutMs, stickyLimitError),
        failureReason(interrupted)
      )
    }
    if (outcome.result.error !== undefined) {
      const message = guestErrorMessage(context.dump(outcome.result.error))
      outcome.result.error.dispose()
      return failed(
        interruptedMessage(interrupted, message, timeoutMs, stickyLimitError),
        failureReason(interrupted)
      )
    }
    const envelope = parseJsonText(context.getString(outcome.result.value))
    outcome.result.value.dispose()
    if (!isGuestEnvelope(envelope)) return failed("Code Mode returned an invalid result")
    if (!envelope.ok) {
      let terminal: CodeModeInterrupt | undefined = interrupted
      if (options.signal.aborted) terminal = "aborted"
      else if (performance.now() >= deadline) terminal = "timed_out"
      return failed(
        interruptedMessage(
          terminal,
          envelope.error?.message ?? "Code Mode failed",
          timeoutMs,
          stickyLimitError
        ),
        failureReason(terminal)
      )
    }
    const resultJson = safeJson(envelope.value ?? null)
    if (Buffer.byteLength(resultJson, "utf8") > maxOutputBytes) {
      return failed(`Code Mode result exceeded ${maxOutputBytes} bytes`, "limit_exceeded")
    }
    return { status: "completed", value: envelope.value ?? null, calls }
  } finally {
    timer?.cancel()
    if (abortListener !== undefined) options.signal.removeEventListener("abort", abortListener)
    internalHalt.abort()
    runtime.removeInterruptHandler()
    if (!finished) {
      finished = true
      try {
        for (const deferred of deferreds) deferred.dispose()
        deferreds.clear()
        const drainDeadline = performance.now() + DRAIN_BUDGET_MS
        runtime.setInterruptHandler(() => performance.now() >= drainDeadline)
        while (performance.now() < drainDeadline) {
          const jobs = runtime.executePendingJobs()
          jobs.error?.dispose()
          if (jobs.error === undefined && jobs.value === 0) break
        }
        runtime.removeInterruptHandler()
        for (const deferred of deferreds) deferred.dispose()
        deferreds.clear()
        await Promise.resolve()
        await Promise.resolve()
        abandoned?.value?.dispose()
        abandoned?.error?.dispose()
        abandoned = undefined
        disposed = true
        context.dispose()
        runtime.dispose()
      } finally {
        liveRuntimes -= 1
      }
    }
  }
}
