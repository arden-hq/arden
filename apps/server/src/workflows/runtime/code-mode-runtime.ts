import { parseJsonText, parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { formatBytes } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { after, type Timer } from "@arden-hq/std/timer"
import { Schema } from "effect"
import { openWorker, type WorkerClient } from "../../lib/worker-client.js"
import { isJsonObject } from "../../persistence/json.js"
import { currentMillis } from "../../runtime/clock.js"
import type { PreparedCode } from "./code-mode-compiler.js"
import type { CodeModeJobs, CodeModeWorkerData, GuestCall } from "./code-mode-jobs.js"
import type { SandboxResult } from "./code-mode-sandbox.js"
import { makeAbortableSemaphore } from "./concurrency.js"
import {
  CPU_LIMIT_MESSAGE,
  guestErrorMessage,
  guestFailure,
  isOutOfMemoryError,
  readableRuntimeError
} from "./guest-errors.js"
import {
  packReplVariableChanges,
  unpackReplVariables,
  type ReplVariableChanges,
  type ReplVariables
} from "./repl-variables.js"

const MEGABYTE = 1024 * 1024
const MIN_MEMORY_LIMIT_BYTES = 16 * MEGABYTE
const SINGLE_RESULT_MEMORY_LIMIT_BYTES = 64 * MEGABYTE
const MEMORY_LIMIT_BYTES = 256 * MEGABYTE
const SHARED_HEAP_BUDGET_BYTES = 1024 * MEGABYTE
const DEFAULT_MAX_SYNC_SLICE_MS = 2_000
const DEFAULT_MAX_TOTAL_CPU_MS = 15_000
const DEFAULT_MAX_CONTROL_CALLS = 10_000
const DEFAULT_MAX_CONTROL_CONCURRENCY = 16

type CodeModeClient = WorkerClient<CodeModeJobs>

const openCodeModeWorker = (
  workerData: CodeModeWorkerData,
  onNotice?: (call: GuestCall) => void
): CodeModeClient =>
  openWorker<CodeModeJobs, GuestCall>({
    name: "code-mode-worker",
    base: import.meta.url,
    workerData,
    ...(onNotice === undefined ? {} : { onNotice })
  })

let compiler: CodeModeClient | undefined
const compile = (): CodeModeClient => {
  if (compiler === undefined || compiler.isClosed())
    compiler = openCodeModeWorker({ memoryLimitBytes: MEMORY_LIMIT_BYTES })
  return compiler
}

interface OpenVm {
  readonly client: CodeModeClient
  readonly maxMemory: number
}

const openVms = new Set<OpenVm>()

const memoryShare = (maxMemory: number): number =>
  Math.min(
    maxMemory,
    Math.max(MIN_MEMORY_LIMIT_BYTES, Math.floor(SHARED_HEAP_BUDGET_BYTES / openVms.size))
  )

const rebalanceMemoryLimits = (): void => {
  for (const { client, maxMemory } of openVms)
    void client.ask("limit", memoryShare(maxMemory)).catch(() => undefined)
}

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

export const prepareQuickJsAsyncBody = (code: string): Promise<PreparedCode> =>
  compile().ask("prepare", code)

export const transformQuickJsCell = (code: string): Promise<string> =>
  compile().ask("transform", code)

export async function validateQuickJsAsyncBody(code: string): Promise<string | undefined> {
  const prepared = await prepareQuickJsAsyncBody(code)
  return prepared.ok ? undefined : prepared.message
}

export interface QuickJsCellRunResult {
  readonly outcome: CodeModeOutcome
  readonly healthy: boolean
}

export interface QuickJsVm {
  readonly run: (options: CodeModeOptions) => Promise<QuickJsCellRunResult>
  readonly saveVariables: () => Promise<ReplVariables | undefined>
  readonly applyVariables: (changes: ReplVariableChanges) => Promise<ReadonlyArray<string>>
  readonly dispose: () => Promise<void>
  readonly isDisposed: () => boolean
}

export async function createQuickJsVm(
  options: { readonly memoryLimitBytes?: number } = {}
): Promise<QuickJsVm> {
  const maxMemory = options.memoryLimitBytes ?? MEMORY_LIMIT_BYTES
  let hostCall: ((name: string, argsJson: string) => Promise<string>) | undefined
  const client = openCodeModeWorker(
    { memoryLimitBytes: Math.min(maxMemory, MEMORY_LIMIT_BYTES) },
    ({ call, name, argsJson }) => {
      void hostCall?.(name, argsJson)
        .then((json) => client.ask("reply", { call, json }))
        .catch(() => undefined)
    }
  )
  const vm: OpenVm = { client, maxMemory }
  openVms.add(vm)
  rebalanceMemoryLimits()

  const dispose = async (): Promise<void> => {
    if (!openVms.delete(vm)) return
    rebalanceMemoryLimits()
    await client.close()
  }

  try {
    await client.ask("open", undefined)
  } catch (cause) {
    await dispose()
    throw cause
  }

  const run = async (runOptions: CodeModeOptions): Promise<QuickJsCellRunResult> => {
    const runtimeName = runOptions.runtimeName ?? CODE_MODE_RUNTIME_NAME
    const timeoutMs = runOptions.timeoutMs ?? 30_000
    const maxSyncSliceMs = runOptions.maxSyncSliceMs ?? DEFAULT_MAX_SYNC_SLICE_MS
    const maxTotalCpuMs = runOptions.maxTotalCpuMs ?? DEFAULT_MAX_TOTAL_CPU_MS
    const maxCalls = runOptions.maxCalls ?? 12
    const maxControlCalls = runOptions.maxControlCalls ?? DEFAULT_MAX_CONTROL_CALLS
    const maxControlConcurrency = Math.max(
      1,
      runOptions.maxControlConcurrency ?? DEFAULT_MAX_CONTROL_CONCURRENCY
    )
    const maxConcurrency = Math.max(1, runOptions.maxConcurrency ?? 4)
    const maxOutputBytes = runOptions.maxOutputBytes ?? MEGABYTE
    const isControlCall = runOptions.isControlCall ?? (() => false)
    const isBoundedControlCall = runOptions.isBoundedControlCall ?? isControlCall
    const deadline = performance.now() + timeoutMs
    const internalHalt = new AbortController()
    const effectiveSignal = AbortSignal.any([runOptions.signal, internalHalt.signal])
    const callSemaphore = makeAbortableSemaphore(maxConcurrency)
    const controlSemaphore = makeAbortableSemaphore(maxControlConcurrency)
    const interrupt = Promise.withResolvers<CodeModeInterrupt>()
    let stickyLimitError: string | undefined
    let outstandingCalls = 0
    const calls: string[] = []
    let callIndex = 0
    let controlCallCount = 0

    const failed = (
      error: string,
      reason: CodeModeFailure = "runtime",
      healthy = false
    ): QuickJsCellRunResult => ({
      outcome: {
        status: "failed",
        error: readableRuntimeError(error),
        reason,
        calls
      },
      healthy
    })

    const interrupted = (reason: CodeModeInterrupt): QuickJsCellRunResult =>
      failed(
        interruptedMessage(reason, "Code Mode failed", timeoutMs, stickyLimitError),
        failureReason(reason)
      )

    if (client.isClosed()) return failed("Code Mode runtime is no longer available")
    if (hostCall !== undefined) return failed("Code Mode runtime is busy")
    if (runOptions.signal.aborted) return failed("Code Mode was cancelled", "cancelled", true)

    const tripStickyLimit = (message: string): void => {
      stickyLimitError ??= message
      internalHalt.abort(new Error(message))
      interrupt.resolve("sticky_limit")
    }

    const encodeResult = (result: Schema.Json): string => {
      const json = safeJson({ ok: true, result })
      const jsonBytes = Buffer.byteLength(json, "utf8")
      if (jsonBytes > SINGLE_RESULT_MEMORY_LIMIT_BYTES) {
        throw new Error(
          `Result too large: a tool returned ${formatBytes(jsonBytes)}, more than the ${formatBytes(SINGLE_RESULT_MEMORY_LIMIT_BYTES)} a script can hold. Ask for less data.`
        )
      }
      return json
    }

    const answer = async (name: string, argsJson: string): Promise<string> => {
      if (stickyLimitError !== undefined) return guestFailure(stickyLimitError)
      const args = parseJsonTextOrUndefined(argsJson)
      if (args === undefined) return guestFailure("Tool arguments must be valid JSON")
      if (!isJsonObject(args)) return guestFailure("Tool arguments must be a JSON object")
      if (isControlCall(name)) {
        const controlIndex = controlCallCount
        controlCallCount += 1
        if (controlCallCount > maxControlCalls) {
          const message = `${runtimeName} exceeded internal control call limit (${maxControlCalls})`
          tripStickyLimit(message)
          return guestFailure(message)
        }
        let releaseControlSlot: (() => void) | undefined
        try {
          if (isBoundedControlCall(name))
            releaseControlSlot = await controlSemaphore.acquire(effectiveSignal)
          const result = await runOptions.call({
            index: controlIndex,
            name,
            args,
            signal: effectiveSignal,
            outstanding: outstandingCalls
          })
          return encodeResult(result)
        } catch (cause) {
          return guestFailure(errorMessage(cause, guestErrorMessage(cause)))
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
        return guestFailure(message)
      }
      calls.push(name)
      outstandingCalls += 1
      let releaseCallSlot: (() => void) | undefined
      try {
        releaseCallSlot = await callSemaphore.acquire(effectiveSignal)
        const result = await runOptions.call({
          index,
          name,
          args,
          signal: effectiveSignal,
          outstanding: outstandingCalls
        })
        return encodeResult(result)
      } catch (cause) {
        return guestFailure(errorMessage(cause, guestErrorMessage(cause)))
      } finally {
        outstandingCalls -= 1
        releaseCallSlot?.()
      }
    }

    const settle = (result: SandboxResult): QuickJsCellRunResult => {
      if (result.kind === "cpu_limit") return interrupted("cpu_limit")
      if (result.kind === "threw")
        return failed(result.message, "runtime", !isOutOfMemoryError(result.message))
      let envelope: unknown
      try {
        envelope = parseJsonText(result.envelope)
      } catch {
        return failed("Code Mode returned an invalid result")
      }
      if (!isGuestEnvelope(envelope)) return failed("Code Mode returned an invalid result")
      if (!envelope.ok) {
        const message = envelope.error?.message ?? "Code Mode failed"
        return performance.now() >= deadline
          ? interrupted("timed_out")
          : failed(message, "runtime", !isOutOfMemoryError(message))
      }
      const value = envelope.value ?? null
      if (Buffer.byteLength(safeJson(value), "utf8") > maxOutputBytes)
        return failed(`Code Mode result exceeded ${maxOutputBytes} bytes`, "limit_exceeded", true)
      return { outcome: { status: "completed", value, calls }, healthy: true }
    }

    let timer: Timer | undefined
    const onAbort = (): void => interrupt.resolve("aborted")
    runOptions.signal.addEventListener("abort", onAbort, { once: true })
    hostCall = answer
    try {
      const program =
        runOptions.harness === undefined
          ? await prepareQuickJsAsyncBody(runOptions.code)
          : ({ ok: true, code: runOptions.harness } as const)
      if (!program.ok) return failed(program.message, "runtime", true)
      timer = after(Math.max(0, deadline - performance.now()), () => interrupt.resolve("timed_out"))
      const result = await Promise.race([
        interrupt.promise,
        client.ask("run", {
          program: {
            kind: runOptions.harness === undefined ? "code" : "harness",
            source: program.code
          },
          nowMs: runOptions.nowMs ?? currentMillis(),
          maxSyncSliceMs,
          maxTotalCpuMs
        })
      ])
      return typeof result === "string" ? interrupted(result) : settle(result)
    } catch (cause) {
      return failed(errorMessage(cause, "Code Mode runtime stopped"))
    } finally {
      timer?.cancel()
      runOptions.signal.removeEventListener("abort", onAbort)
      internalHalt.abort()
      hostCall = undefined
    }
  }

  return {
    run,
    saveVariables: async () => {
      const packed = await client.ask("save", undefined)
      return packed === undefined ? undefined : unpackReplVariables(packed)
    },
    applyVariables: (changes) => client.ask("apply", packReplVariableChanges(changes)),
    dispose,
    isDisposed: client.isClosed
  }
}

export async function executeCodeMode(options: CodeModeOptions): Promise<CodeModeOutcome> {
  const vm = await createQuickJsVm()
  try {
    const { outcome } = await vm.run(options)
    return outcome
  } finally {
    await vm.dispose()
  }
}
