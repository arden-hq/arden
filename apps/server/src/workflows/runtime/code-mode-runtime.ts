import { parseJsonText, parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { formatBytes } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { after, type Timer } from "@arden-hq/std/timer"
import { Predicate, Schema } from "effect"
import { getQuickJS, type QuickJSDeferredPromise, type QuickJSHandle } from "quickjs-emscripten"
import { isJsonObject } from "../../persistence/json.js"
import { currentMillis } from "../../runtime/clock.js"

const MEGABYTE = 1024 * 1024
const MIN_MEMORY_LIMIT_BYTES = 64 * MEGABYTE
const MEMORY_LIMIT_BYTES = 256 * MEGABYTE
const SHARED_HEAP_BUDGET_BYTES = 1024 * MEGABYTE
const STACK_LIMIT_BYTES = MEGABYTE
const DRAIN_BUDGET_MS = 50
let liveRuntimes = 0

export const CODE_MODE_RUNTIME_NAME = "Code Mode"

type CodeModeFailure = "cancelled" | "timed_out" | "runtime"
type CodeModeInterrupt = "aborted" | "timed_out"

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

export interface CodeModeOptions {
  readonly code: string
  readonly signal: AbortSignal
  readonly call: (request: {
    readonly index: number
    readonly name: string
    readonly args: Readonly<Record<string, Schema.Json>>
    readonly signal: AbortSignal
  }) => Promise<Schema.Json>
  readonly timeoutMs?: number
  readonly maxCalls?: number
  readonly maxConcurrency?: number
  readonly maxOutputBytes?: number
  readonly runtimeName?: string
}

type HostEnvelope = {
  readonly ok: boolean
  readonly result?: Schema.Json
  readonly error?: { readonly message: string }
}

type ResultHandles =
  | { readonly value: QuickJSHandle; readonly error: undefined }
  | { readonly value?: undefined; readonly error: QuickJSHandle }

const failureReason = (interrupted: CodeModeInterrupt | undefined): CodeModeFailure =>
  interrupted === "aborted" ? "cancelled" : (interrupted ?? "runtime")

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
  timeoutMs: number
): string => {
  if (interrupted === "aborted") return "Code Mode was cancelled"
  if (interrupted === "timed_out") return `Code Mode timed out after ${timeoutMs}ms`
  return fallback
}

const guestProgram = (code: string): string => `
      (async () => {
        try {
          const value = await (async () => { "use strict"; ${code}\n })();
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

export const CODE_MODE_FRAME_LINES =
  guestProgram("\u0001").split("\u0001")[0]?.match(/\n/g)?.length ?? 0

const GUEST_BOOTSTRAP = `
(() => {
  const call = globalThis.__ardenCall;
  const parseUrl = globalThis.__ardenParseUrl;
  delete globalThis.__ardenCall;
  delete globalThis.__ardenParseUrl;
  globalThis.tools = Object.freeze({
    call: async (name, args = {}) => {
      let encoded;
      try { encoded = JSON.stringify(args); }
      catch { throw new TypeError("Tool arguments must be JSON-serializable"); }
      if (encoded === undefined) throw new TypeError("Tool arguments must be JSON-serializable");
      const response = JSON.parse(await call(String(name), encoded));
      if (response.ok) return response.result;
      throw new Error(response.error?.message || "Tool call failed");
    }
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
  globalThis.Date = undefined;
  Math.random = undefined;
})()
`

export async function executeCodeMode(options: CodeModeOptions): Promise<CodeModeOutcome> {
  const runtimeName = options.runtimeName ?? CODE_MODE_RUNTIME_NAME
  const timeoutMs = options.timeoutMs ?? 30_000
  const maxCalls = options.maxCalls ?? 12
  const maxConcurrency = options.maxConcurrency ?? 4
  const maxOutputBytes = options.maxOutputBytes ?? MEGABYTE
  const deadline = currentMillis() + timeoutMs
  const calls: string[] = []
  let activeCalls = 0
  const waitingCalls: Array<() => void> = []
  let totalOutputBytes = 0
  let callIndex = 0
  let finished = false
  const failed = (error: string, reason: CodeModeFailure = "runtime"): CodeModeOutcome => ({
    status: "failed",
    error: readableRuntimeError(error),
    reason,
    calls
  })
  const errEnv = (message: string): string =>
    safeJson({ ok: false, error: { message } } satisfies HostEnvelope)

  const hostCall = async (name: string, argsJson: string): Promise<string> => {
    const index = callIndex++
    if (index >= maxCalls) {
      return errEnv(
        runtimeName === CODE_MODE_RUNTIME_NAME
          ? `Code Mode allows at most ${maxCalls} tool calls`
          : `${runtimeName} allows at most ${maxCalls} calls`
      )
    }
    const args = parseJsonTextOrUndefined(argsJson)
    if (args === undefined) return errEnv("Tool arguments must be valid JSON")
    if (!isJsonObject(args)) return errEnv("Tool arguments must be a JSON object")
    calls.push(name)
    if (activeCalls >= maxConcurrency) await new Promise<void>((r) => waitingCalls.push(r))
    activeCalls += 1
    try {
      const result = await options.call({ index, name, args, signal: options.signal })
      const json = safeJson({ ok: true, result } satisfies HostEnvelope)
      const jsonBytes = Buffer.byteLength(json, "utf8")
      if (jsonBytes > MIN_MEMORY_LIMIT_BYTES) {
        throw new Error(
          `Result too large: a tool returned ${formatBytes(jsonBytes)}, more than the ${formatBytes(MIN_MEMORY_LIMIT_BYTES)} a script can hold. Ask for less data.`
        )
      }
      totalOutputBytes += jsonBytes
      if (totalOutputBytes > maxOutputBytes) {
        throw new Error(`${runtimeName} output exceeded ${maxOutputBytes} bytes`)
      }
      return json
    } catch (cause) {
      return errEnv(errorMessage(cause, guestErrorMessage(cause)))
    } finally {
      activeCalls -= 1
      waitingCalls.shift()?.()
    }
  }

  const quickJs = await getQuickJS()
  const runtime = quickJs.newRuntime()
  runtime.setMemoryLimit(
    Math.max(
      MIN_MEMORY_LIMIT_BYTES,
      Math.min(MEMORY_LIMIT_BYTES, Math.floor(SHARED_HEAP_BUDGET_BYTES / (liveRuntimes + 1)))
    )
  )
  runtime.setMaxStackSize(STACK_LIMIT_BYTES)
  const context = runtime.newContext()
  const deferreds = new Set<QuickJSDeferredPromise>()
  let abandoned: ResultHandles | undefined

  const pumpJobs = (): void => {
    if (!finished) runtime.executePendingJobs().error?.dispose()
  }

  let interrupted: CodeModeInterrupt | undefined
  runtime.setInterruptHandler(() => {
    if (options.signal.aborted) {
      interrupted = "aborted"
      return true
    }
    if (currentMillis() >= deadline) {
      interrupted = "timed_out"
      return true
    }
    return false
  })

  let timer: Timer | undefined
  let abortListener: (() => void) | undefined
  liveRuntimes += 1
  try {
    const rpc = context.newFunction("__ardenCall", (nameHandle, argsHandle) => {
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

    const bootstrap = context.evalCode(GUEST_BOOTSTRAP)
    if (bootstrap.error !== undefined) {
      const message = guestErrorMessage(context.dump(bootstrap.error))
      bootstrap.error.dispose()
      return failed(message)
    }
    bootstrap.value.dispose()

    const evaluated = context.evalCode(guestProgram(options.code))
    if (evaluated.error !== undefined) {
      const message = interruptedMessage(
        interrupted,
        guestErrorMessage(context.dump(evaluated.error)),
        timeoutMs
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
      if (finished) disposeResult(result)
      else abandoned = result
    })
    pumpJobs()

    const timeout = new Promise<"timed_out">((resolve) => {
      timer = after(Math.max(0, deadline - currentMillis()), () => resolve("timed_out"))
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
      aborted.then((status) => ({ status, result: undefined }))
    ])
    if (outcome.status !== "settled") {
      return failed(
        interruptedMessage(outcome.status, "Code Mode failed", timeoutMs),
        failureReason(outcome.status)
      )
    }

    abandoned = undefined
    if (outcome.result.error !== undefined) {
      const message = guestErrorMessage(context.dump(outcome.result.error))
      outcome.result.error.dispose()
      return failed(interruptedMessage(interrupted, message, timeoutMs), failureReason(interrupted))
    }
    const envelope = parseJsonText(context.getString(outcome.result.value))
    outcome.result.value.dispose()
    if (!isGuestEnvelope(envelope)) return failed("Code Mode returned an invalid result")
    if (!envelope.ok) {
      let terminal: CodeModeInterrupt | undefined = interrupted
      if (options.signal.aborted) terminal = "aborted"
      else if (currentMillis() >= deadline) terminal = "timed_out"
      return failed(
        interruptedMessage(terminal, envelope.error?.message ?? "Code Mode failed", timeoutMs),
        failureReason(terminal)
      )
    }
    const resultJson = safeJson(envelope.value ?? null)
    if (Buffer.byteLength(resultJson, "utf8") > maxOutputBytes) {
      return failed(`Code Mode result exceeded ${maxOutputBytes} bytes`)
    }
    return { status: "completed", value: envelope.value ?? null, calls }
  } finally {
    timer?.cancel()
    if (abortListener !== undefined) options.signal.removeEventListener("abort", abortListener)
    runtime.removeInterruptHandler()
    if (!finished) {
      finished = true
      for (const deferred of deferreds) deferred.dispose()
      deferreds.clear()
      const drainDeadline = currentMillis() + DRAIN_BUDGET_MS
      runtime.setInterruptHandler(() => currentMillis() >= drainDeadline)
      while (currentMillis() < drainDeadline) {
        const jobs = runtime.executePendingJobs()
        jobs.error?.dispose()
        if (jobs.error === undefined && jobs.value === 0) break
      }
      runtime.removeInterruptHandler()
      await Promise.resolve()
      abandoned?.value?.dispose()
      abandoned?.error?.dispose()
      abandoned = undefined
      context.dispose()
      runtime.dispose()
      liveRuntimes -= 1
    }
  }
}
