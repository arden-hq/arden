import { parseJsonText } from "@arden-hq/protocol/common"
import { formatBytes } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { after } from "@arden-hq/std/timer"
import { Schema } from "effect"
import {
  getQuickJS,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type VmCallResult
} from "quickjs-emscripten"
import { currentMillis } from "../runtime/clock.js"

const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isJson = Schema.is(Schema.Json)
const COMPUTER_RESULT_KEY = "computer"
const MAX_BYTES = 1024 * 1024
const MAX_ARGUMENT_BYTES = 64 * 1024

export interface ComputerCell {
  readonly code: string
  readonly signal: AbortSignal
  readonly call: (
    name: string,
    args: Readonly<Record<string, Schema.Json>>,
    index: number,
    signal: AbortSignal
  ) => Promise<Schema.Json>
  readonly timeoutMs?: number
}

interface ActiveCell {
  readonly input: ComputerCell
  readonly controller: AbortController
  readonly deadline: number
  readonly pending: Set<Promise<void>>
  calls: number
  bytes: number
}

export class ComputerKernel {
  #active: ActiveCell | undefined
  #closed = false
  #cpuDeadline = 0
  readonly #deferreds = new Set<QuickJSDeferredPromise>()

  private constructor(readonly context: QuickJSContext) {}

  static async create(): Promise<ComputerKernel> {
    const quickJs = await getQuickJS()
    const runtime = quickJs.newRuntime()
    runtime.setMemoryLimit(64 * 1024 * 1024)
    runtime.setMaxStackSize(1024 * 1024)
    const kernel = new ComputerKernel(runtime.newContext())
    const shouldInterrupt = (): boolean =>
      kernel.#closed ||
      kernel.#active === undefined ||
      kernel.#active.controller.signal.aborted ||
      currentMillis() >= Math.min(kernel.#active.deadline, kernel.#cpuDeadline)
    const rpc = kernel.context.newFunction("__call", (name, args) => {
      const active = kernel.#active
      if (active === undefined) throw new Error("No active computer cell")
      const deferred = kernel.context.newPromise()
      kernel.#deferreds.add(deferred)
      const operation = kernel.#call(
        active,
        kernel.context.getString(name),
        kernel.context.getString(args)
      ).then((json) => {
        if (kernel.#closed || kernel.#active !== active) return
        const value = kernel.context.newString(json)
        deferred.resolve(value)
        value.dispose()
        kernel.#deferreds.delete(deferred)
        deferred.dispose()
        kernel.#cpuDeadline = currentMillis() + 100
        const jobs = runtime.executePendingJobs()
        if (jobs.error !== undefined) {
          jobs.error.dispose()
          active.controller.abort(new Error("Computer script exceeded its CPU budget"))
        }
      })
      active.pending.add(operation)
      void operation.finally(() => active.pending.delete(operation))
      return deferred.handle
    })
    kernel.context.setProp(kernel.context.global, "__call", rpc)
    rpc.dispose()
    const bootstrap = kernel.context.evalCode(COMPUTER_BOOTSTRAP)
    if (bootstrap.error !== undefined) {
      bootstrap.error.dispose()
      kernel.close()
      throw new Error("Computer runtime initialization failed")
    }
    bootstrap.value.dispose()
    runtime.setInterruptHandler(shouldInterrupt)
    return kernel
  }

  get closed(): boolean {
    return this.#closed
  }

  #unwrap(result: VmCallResult<QuickJSHandle>): QuickJSHandle {
    if (result.error !== undefined) {
      const message = JSON.stringify(this.context.dump(result.error))
      result.error.dispose()
      throw new Error(message)
    }
    return result.value
  }

  async execute(input: ComputerCell): Promise<Schema.Json> {
    if (this.#closed) throw new Error("Computer session reset; create a new session")
    if (this.#active !== undefined) throw new Error("A computer cell is already running")
    input.signal.throwIfAborted()
    const controller = new AbortController()
    const timeoutMs = input.timeoutMs ?? 30_000
    const active: ActiveCell = {
      input,
      controller,
      deadline: currentMillis() + timeoutMs,
      pending: new Set(),
      calls: 0,
      bytes: 0
    }
    this.#active = active
    const abort = (): void => controller.abort(input.signal.reason)
    input.signal.addEventListener("abort", abort, { once: true })
    const timer = after(timeoutMs, () =>
      controller.abort(new Error("Computer cell timed out; observe before acting again"))
    )
    let onAbort: (() => void) | undefined
    try {
      this.#cpuDeadline = currentMillis() + 100
      const evalHandle = this.#unwrap(
        this.context.evalCode(
          `(async () => { "use strict"; ${input.code}\n })().then(value => JSON.stringify(value === undefined ? null : value))`
        )
      )
      const pending = this.context.resolvePromise(evalHandle)
      evalHandle.dispose()
      this.context.runtime.executePendingJobs().error?.dispose()
      const interrupted = new Promise<never>((_, reject) => {
        onAbort = () =>
          reject(new Error("Computer cell stopped; its last action may have completed"))
        if (controller.signal.aborted) onAbort()
        else controller.signal.addEventListener("abort", onAbort, { once: true })
      })
      const resolvedHandle = this.#unwrap(await Promise.race([pending, interrupted]))
      const json = this.context.getString(resolvedHandle)
      resolvedHandle.dispose()
      if (active.pending.size !== 0)
        throw new Error("Await every computer operation; unfinished operations reset the session")
      if (Buffer.byteLength(json) > MAX_BYTES)
        throw new Error(`Computer result exceeds ${formatBytes(MAX_BYTES)}`)
      const value = parseJsonText(json)
      if (!isJson(value)) throw new Error("Computer result is not JSON")
      return value
    } catch (cause) {
      if (
        this.#closed ||
        controller.signal.aborted ||
        currentMillis() >= Math.min(active.deadline, this.#cpuDeadline) ||
        active.pending.size !== 0 ||
        this.context.runtime.hasPendingJob()
      ) {
        controller.abort(cause)
        this.close()
      }
      throw cause
    } finally {
      timer.cancel()
      input.signal.removeEventListener("abort", abort)
      if (onAbort !== undefined) controller.signal.removeEventListener("abort", onAbort)
      this.#active = undefined
    }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#active?.controller.abort(new Error("Computer session reset"))
    for (const deferred of this.#deferreds) deferred.dispose()
    this.#deferreds.clear()
    this.context.dispose()
    this.context.runtime.dispose()
  }

  async #call(active: ActiveCell, name: string, encoded: string): Promise<string> {
    try {
      active.controller.signal.throwIfAborted()
      if (++active.calls > 32) throw new Error("Computer cells allow at most 32 operations")
      if (Buffer.byteLength(encoded) > MAX_ARGUMENT_BYTES)
        throw new Error(`Computer arguments exceed ${formatBytes(MAX_ARGUMENT_BYTES)}`)
      const args = parseJsonText(encoded)
      if (!isJsonObject(args)) throw new Error("Computer arguments must be a JSON object")
      const result = await active.input.call(name, args, active.calls, active.controller.signal)
      active.controller.signal.throwIfAborted()
      const value =
        name.startsWith("computer_") && isJsonObject(result) && "data" in result
          ? {
              data: isJsonObject(result.data)
                ? Object.fromEntries(
                    Object.entries(result.data).filter(([key]) => key !== COMPUTER_RESULT_KEY)
                  )
                : result.data
            }
          : result
      const json = JSON.stringify({ ok: true, value })
      active.bytes += Buffer.byteLength(json)
      if (active.bytes > MAX_BYTES)
        throw new Error(`Computer observations exceed ${formatBytes(MAX_BYTES)}; narrow the query`)
      return json
    } catch (cause) {
      return JSON.stringify({ ok: false, error: errorMessage(cause) })
    }
  }
}

const COMPUTER_BOOTSTRAP = `(() => {
  const host = globalThis.__call;
  delete globalThis.__call;
  const call = async (name, args = {}) => {
    const result = JSON.parse(await host(name, JSON.stringify(args)));
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const makeExclusive = (label) => {
    let busy = false;
    return async (op) => {
      if (busy) throw new Error("Await the previous operation on this " + label);
      busy = true;
      try { return await op(); } finally { busy = false; }
    };
  };
  const observeAfter = async (observe, action_result) => {
    try { return {...await observe(), action_result}; }
    catch (error) { return {action_result, observation_error: String(error)}; }
  };
  globalThis.state = Object.create(null);
  const native = async (name, args) => (await call(name, args)).data;
  const browser = async (name, args) => { const r = await call(name, args); return r.data ?? {content: r.content}; };
  const windowHandle = (target) => {
    let latest, readOptions = {};
    const exclusive = makeExclusive("window");
    const observe = async (options = readOptions) => {
      latest = undefined; readOptions = options;
      const r = await native("computer_read", {...options, operation: "state", target});
      latest = r; return r.state;
    };
    return Object.freeze({
      target,
      observe: (options = {}) => exclusive(() => observe(options)),
      act: (options) => exclusive(async () => {
        if (!latest?.observation) throw new Error("Observe this window before acting");
        const prev = latest; latest = undefined;
        const r = await native("computer_act", {
          ...options, target, observation: prev.observation,
          ...((options.action === "pixel_click" || options.action === "drag") && options.capture === undefined && readOptions.screenshot
            ? {capture: prev.state.capture_id} : {})
        });
        return observeAfter(observe, r.state);
      })
    });
  };
  const tabHandle = (tab_ref) => {
    let latest, readOptions = {};
    const exclusive = makeExclusive("tab");
    const observe = async (options = readOptions) => {
      latest = undefined; readOptions = {...options};
      const r = await browser("browser_snapshot", {...options, tab_ref});
      if ((options.mode ?? "interactive") === "interactive") latest = r;
      return r;
    };
    return Object.freeze({
      observe: (options = {}) => exclusive(() => observe(options)),
      act: (options) => exclusive(async () => {
        if (!latest) throw new Error("Observe this tab in interactive mode before acting");
        const {observe: read = readOptions, ...action} = options;
        const prev = latest; latest = undefined; readOptions = {...read};
        const interactive = (read.mode ?? "interactive") === "interactive" && read.grep === undefined;
        const {page, ...result} = await browser("browser_act", {
          ...action, tab_ref, profile_ref: prev.tab.profile_ref, origin: prev.origin,
          snapshot_ref: prev.snapshot_ref,
          snapshot: interactive ? {scope: read.scope, depth: read.depth, max_chars: read.max_chars} : "none"
        });
        if (page !== undefined) { latest = page; return {...page, action_result: result}; }
        return observeAfter(() => observe(read), result);
      }),
      screenshot: () => exclusive(() => call("browser_screenshot", {tab_ref})),
      pointer: (options) => exclusive(async () => { latest = undefined; return browser("browser_pointer", {...options, tab_ref}); }),
      wait: (options) => exclusive(async () => { latest = undefined; return browser("browser_wait", {...options, tab_ref}); })
    });
  };
  globalThis.cua = Object.freeze({
    apps: async () => (await native("computer_read", {operation:"apps"})).state,
    launch: async (options) => (await native("computer_launch", options)).state,
    clipboard: Object.freeze({writeText: async (text) => (await native("computer_clipboard_write", {text})).state}),
    windows: async (pid) => (await native("computer_read", {operation:"windows", pid})).state,
    window: (target) => windowHandle(Object.freeze({pid:target.pid, window_id:target.window_id})),
    tabs: () => browser("browser_tabs"),
    tab: (tab_ref) => tabHandle(tab_ref)
  });
  globalThis.console = undefined;
  globalThis.Date = undefined;
  Math.random = undefined;
})()`
