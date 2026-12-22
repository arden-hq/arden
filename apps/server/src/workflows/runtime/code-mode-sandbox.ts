import { getQuickJS, type QuickJSDeferredPromise, type QuickJSHandle } from "quickjs-emscripten"
import { GUEST_BOOTSTRAP } from "./code-mode-guest-bootstrap.js"
import { guestErrorMessage, guestFailure, readableRuntimeError } from "./guest-errors.js"
import { installReplVariableStore, type ReplVariableStore } from "./repl-variable-store.js"

const STACK_LIMIT_BYTES = 1024 * 1024
const BOOTSTRAP_BUDGET_MS = 2_000
const DRAIN_BUDGET_MS = 50
const MAX_CALL_ARGS_CHARS = 20 * 1024 * 1024

export interface SandboxCell {
  readonly harness: string
  readonly nowMs: number
  readonly maxSyncSliceMs: number
  readonly maxTotalCpuMs: number
  readonly maxOutputBytes: number
}

export type SandboxResult =
  | { readonly kind: "settled"; readonly envelope: string }
  | { readonly kind: "threw"; readonly message: string }
  | { readonly kind: "cpu_limit" }
  | { readonly kind: "output_limit" }

export interface Sandbox extends ReplVariableStore {
  readonly run: (cell: SandboxCell) => Promise<SandboxResult>
  readonly reply: (input: { readonly call: number; readonly json: string }) => void
  readonly setMemoryLimit: (bytes: number) => void
}

interface ActiveCell {
  readonly calls: Map<number, QuickJSDeferredPromise>
  readonly stopped: PromiseWithResolvers<SandboxResult>
  readonly pump: () => void
}

export const createSandbox = async (options: {
  readonly memoryLimitBytes: number
  readonly onCall: (call: {
    readonly call: number
    readonly name: string
    readonly argsJson: string
  }) => void
}): Promise<Sandbox> => {
  const runtime = (await getQuickJS()).newRuntime()
  runtime.setMemoryLimit(options.memoryLimitBytes)
  runtime.setMaxStackSize(STACK_LIMIT_BYTES)
  const context = runtime.newContext()
  let active: ActiveCell | undefined
  let nowMs = 0
  let nextCall = 0

  const settle = (deferred: QuickJSDeferredPromise, json: string): void => {
    const resolve = (text: string): void => {
      const handle = context.newString(text)
      try {
        deferred.resolve(handle)
      } finally {
        handle.dispose()
      }
    }
    try {
      resolve(json)
    } catch {
      try {
        resolve(guestFailure("out of memory"))
      } catch {}
    }
    deferred.dispose()
  }

  const drain = (): void => {
    const deadline = performance.now() + DRAIN_BUDGET_MS
    runtime.setInterruptHandler(() => performance.now() >= deadline)
    while (performance.now() < deadline) {
      const jobs = runtime.executePendingJobs()
      jobs.error?.dispose()
      if (jobs.error === undefined && jobs.value === 0) break
    }
    runtime.removeInterruptHandler()
  }

  const rpc = context.newFunction("__ardenCall", (nameHandle, argsHandle) => {
    const cell = active
    if (cell === undefined) return context.undefined
    const argsJson = context.getString(argsHandle)
    if (argsJson.length > MAX_CALL_ARGS_CHARS)
      throw new Error(
        "Arguments too large: one call can send at most 20 MB. Send less data, or split it over several calls."
      )
    const deferred = context.newPromise()
    const call = nextCall++
    cell.calls.set(call, deferred)
    void deferred.settled.then(cell.pump)
    options.onCall({
      call,
      name: context.getString(nameHandle),
      argsJson
    })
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

  const nowMsFn = context.newFunction("__ardenNowMs", () => context.newNumber(nowMs))
  context.setProp(context.global, "__ardenNowMs", nowMsFn)
  nowMsFn.dispose()

  const bootstrapDeadline = performance.now() + BOOTSTRAP_BUDGET_MS
  runtime.setInterruptHandler(() => performance.now() >= bootstrapDeadline)
  const bootstrap = context.evalCode(GUEST_BOOTSTRAP, "bootstrap.js")
  runtime.removeInterruptHandler()
  if (bootstrap.error !== undefined)
    throw new Error(readableRuntimeError(guestErrorMessage(context.dump(bootstrap.error))))
  const rpcHandle = bootstrap.value
  const variables = installReplVariableStore(runtime, context)

  const thrown = (error: QuickJSHandle): SandboxResult => {
    const message = guestErrorMessage(context.dump(error))
    error.dispose()
    return { kind: "threw", message }
  }

  const evaluate = (harness: string): ReturnType<typeof context.evalCode> => {
    const compiled = context.evalCode(harnessProgram(harness), "script-harness.js")
    if (compiled.error !== undefined) return compiled
    const invoked = context.callFunction(compiled.value, context.undefined, rpcHandle)
    compiled.value.dispose()
    return invoked
  }

  return {
    ...variables,
    setMemoryLimit: (bytes) => runtime.setMemoryLimit(bytes),
    reply: ({ call, json }) => {
      const deferred = active?.calls.get(call)
      if (deferred === undefined) return
      active?.calls.delete(call)
      settle(deferred, json)
    },
    run: async ({ harness, maxSyncSliceMs, maxTotalCpuMs, maxOutputBytes, ...cell }) => {
      nowMs = cell.nowMs
      const stopped = Promise.withResolvers<SandboxResult>()
      const calls = new Map<number, QuickJSDeferredPromise>()
      let usedCpuMs = 0
      let sliceStartedAt = Infinity
      let exceeded = false
      const runSlice = <A>(step: () => A): A => {
        sliceStartedAt = performance.now()
        try {
          return step()
        } finally {
          usedCpuMs += performance.now() - sliceStartedAt
          sliceStartedAt = Infinity
          if (exceeded) stopped.resolve({ kind: "cpu_limit" })
        }
      }
      const pump = (): void => {
        if (active?.calls !== calls || exceeded) return
        runSlice(() => runtime.executePendingJobs()).error?.dispose()
      }
      active = { calls, stopped, pump }
      runtime.setInterruptHandler(() => {
        const sliceMs = performance.now() - sliceStartedAt
        exceeded ||= sliceMs >= maxSyncSliceMs || usedCpuMs + sliceMs >= maxTotalCpuMs
        return exceeded
      })
      try {
        const evaluated = runSlice(() => evaluate(harness))
        if (evaluated.error !== undefined) {
          const failure = thrown(evaluated.error)
          return exceeded ? { kind: "cpu_limit" } : failure
        }
        const promise = context.resolvePromise(evaluated.value)
        evaluated.value.dispose()
        pump()
        return await Promise.race([
          stopped.promise,
          promise.then((result): SandboxResult => {
            if (result.error !== undefined) return thrown(result.error)
            const envelope = context.getString(result.value)
            result.value.dispose()
            return valueBytes(envelope) > maxOutputBytes
              ? { kind: "output_limit" }
              : { kind: "settled", envelope }
          })
        ])
      } finally {
        active = undefined
        for (const deferred of calls.values())
          settle(
            deferred,
            guestFailure("Tool call was abandoned when the previous Code Mode cell finished")
          )
        drain()
      }
    }
  }
}

const VALUE_PREFIX = '{"ok":true,"value":'

const valueBytes = (envelope: string): number =>
  envelope.startsWith(VALUE_PREFIX)
    ? Buffer.byteLength(envelope, "utf8") - VALUE_PREFIX.length - 1
    : 0

const harnessProgram = (harness: string): string => `
  ((__rpc) => (async () => {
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
  })())
`
