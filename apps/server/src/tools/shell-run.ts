import { after, type Timer } from "@arden-hq/std/timer"

import { BUBBLEWRAP_PATH, bubblewrapFailure } from "../runtime/command-sandbox.js"
import type { LocalPathPolicy } from "../storage/local-paths.js"
import {
  PROCESS_EXIT,
  spawnLiveProcess,
  type LiveProcess,
  type ProcessInput
} from "../terminals/live-process.js"
import {
  sandboxDenialNote,
  sandboxUnavailable,
  shellInvocation,
  shellRuntime,
  type ShellInvocation,
  type ShellRuntimeOptions
} from "./shell-invocation.js"
import { toolFault, toolRefusal } from "./tool-failure.js"

const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024
export const MAX_CAPTURE_BYTES = 1024 * 1024
const FRAME_BYTES = 8 * 1024
const FLUSH_INTERVAL_MS = 50
const EMPTY = Buffer.alloc(0)

type ToolOutputStreamName = "stdout" | "stderr"
interface ToolOutputFrame {
  readonly stream: ToolOutputStreamName
  readonly delta: string
}

class BoundedCapture {
  readonly #half: number
  #head = Buffer.alloc(0)
  #tail = Buffer.alloc(0)
  #total = 0

  constructor(readonly limit: number) {
    this.#half = Math.floor(limit / 2)
  }

  append(chunk: Buffer): void {
    this.#total += chunk.byteLength
    if (this.#head.byteLength < this.#half) {
      this.#head = Buffer.concat([
        this.#head,
        chunk.subarray(0, this.#half - this.#head.byteLength)
      ])
    }
    this.#tail = Buffer.concat([this.#tail, chunk])
    if (this.#tail.byteLength > this.#half) {
      this.#tail = this.#tail.subarray(this.#tail.byteLength - this.#half)
    }
  }

  get totalBytes(): number {
    return this.#total
  }

  bytes(): Buffer {
    if (this.#total <= this.limit) {
      if (this.#total <= this.#head.byteLength) return this.#head
      const overlap = Math.max(0, this.#head.byteLength + this.#tail.byteLength - this.#total)
      return Buffer.concat([this.#head, this.#tail.subarray(overlap)])
    }
    return Buffer.concat([
      this.#head,
      Buffer.from(`\n\n[... ${this.#total - this.limit} bytes omitted ...]\n\n`),
      this.#tail
    ])
  }

  text(): string {
    return this.bytes().toString("utf8")
  }
}

const utf8FrameLength = (buffer: Buffer, limit: number): number => {
  const end = Math.min(buffer.byteLength, limit)
  if (end === 0) return 0
  const floor = Math.max(0, end - 4)
  let lead = end - 1
  while (lead > floor && (buffer.readUInt8(lead) & 0xc0) === 0x80) lead -= 1
  const byte = buffer.readUInt8(lead)
  let width = 4
  if (byte < 0x80) width = 1
  else if (byte < 0xe0) width = 2
  else if (byte < 0xf0) width = 3
  return lead + width <= end ? end : lead
}

const makeToolOutputStream = (
  emit: (frame: ToolOutputFrame) => Promise<void>,
  quotaBytes: number
) => {
  const pending = new Map<ToolOutputStreamName, Buffer>()
  let budget = quotaBytes
  let closed = false
  let timer: Timer | undefined
  let settled: Promise<void> = Promise.resolve()

  const drain = (final: boolean): void => {
    timer?.cancel()
    timer = undefined
    for (const [stream, buffered] of pending) {
      let rest = buffered
      while (budget > 0 && rest.byteLength > 0) {
        const limit = Math.min(FRAME_BYTES, budget)
        const length =
          final && rest.byteLength <= limit ? rest.byteLength : utf8FrameLength(rest, limit)
        if (length === 0) break
        const delta = rest.subarray(0, length).toString("utf8")
        settled = settled.then(() => emit({ stream, delta })).catch(() => undefined)
        budget -= length
        rest = rest.subarray(length)
      }
      pending.set(stream, budget > 0 ? rest : EMPTY)
    }
  }

  return {
    write: (stream: ToolOutputStreamName, chunk: Buffer): void => {
      if (closed || budget <= 0) return
      const buffered = Buffer.concat([pending.get(stream) ?? EMPTY, chunk])
      pending.set(stream, buffered)
      if (buffered.byteLength >= FRAME_BYTES) drain(false)
      else if (timer === undefined) timer = after(FLUSH_INTERVAL_MS, () => drain(false))
    },
    close: (): Promise<void> => {
      drain(true)
      closed = true
      return settled
    }
  }
}

export class CommandInterrupted extends Error {
  constructor(
    message: string,
    readonly output: Buffer,
    readonly outputTruncated: boolean
  ) {
    super(message)
  }
}

export const COMMAND_STATE = { exited: "exited", running: "running" } as const

export interface CommandExited {
  readonly state: typeof COMMAND_STATE.exited
  readonly output: string
  readonly exitCode: number
  readonly stdoutBytes: number
  readonly stderrBytes: number
  readonly fullOutput?: Buffer
  readonly fullOutputTruncated: boolean
}

export interface CommandRunning {
  readonly state: typeof COMMAND_STATE.running
  readonly output: string
}

interface CommandOptions extends ShellRuntimeOptions {
  readonly onOutput?: (frame: ToolOutputFrame) => Promise<void>
  readonly onYield?: () => void
  readonly fullOutput?: "artifact" | "managed"
  readonly waitForExit?: boolean
  readonly input?: ProcessInput
  readonly spawn?: (invocation: ShellInvocation, input: ProcessInput) => LiveProcess
}

const formatOutput = (stdout: BoundedCapture, stderr: BoundedCapture): string => {
  const stderrText = stderr.text()
  return [stdout.text(), ...(stderrText.length === 0 ? [] : [`[stderr]\n${stderrText}`])]
    .filter((part) => part.length > 0)
    .join("\n")
}

export const runCommandUntil = async (
  command: string,
  cwd: string,
  signal: AbortSignal,
  policy: LocalPathPolicy,
  options: CommandOptions & { readonly yieldMs: number }
): Promise<CommandExited | CommandRunning> => {
  if (signal.aborted) {
    throw toolRefusal("The command was cancelled before it started.", "Command cancelled")
  }
  const invocation = await shellInvocation(command, cwd, policy, shellRuntime(options))
  if (signal.aborted) {
    throw toolRefusal("The command was cancelled before it started.", "Command cancelled")
  }
  return new Promise((resolve, reject) => {
    const stdout = new BoundedCapture(MAX_CAPTURE_BYTES)
    const stderr = new BoundedCapture(MAX_CAPTURE_BYTES)
    const full = new BoundedCapture(MAX_ARTIFACT_BYTES)
    const captured = () =>
      options.fullOutput === "managed" && full.totalBytes > MAX_CAPTURE_BYTES
        ? full.text()
        : formatOutput(stdout, stderr)
    const live =
      options.onOutput === undefined
        ? undefined
        : makeToolOutputStream(options.onOutput, MAX_CAPTURE_BYTES)
    const child = (options.spawn ?? ((spec, mode) => spawnLiveProcess(spec, { input: mode })))(
      invocation,
      options.input ?? "closed"
    )
    let settled = false

    const finish = (effect: () => void): void => {
      if (settled) return
      settled = true
      timer.cancel()
      signal.removeEventListener("abort", onAbort)
      stopData()
      stopExit()
      stopError()
      if (live === undefined) effect()
      else void live.close().then(effect)
    }
    const interrupt = (reason: string): void => {
      child.kill()
      finish(() =>
        reject(new CommandInterrupted(reason, full.bytes(), full.totalBytes > MAX_ARTIFACT_BYTES))
      )
    }
    const onAbort = (): void =>
      interrupt("The command was cancelled after it started; its side effects may have landed.")
    const timer = after(options.yieldMs, () => {
      if (options.waitForExit) {
        interrupt(
          `The command exceeded ${options.yieldMs} ms and was stopped. Its effects may have landed. Inspect state before retrying.`
        )
        return
      }
      options.onYield?.()
      finish(() => resolve({ state: COMMAND_STATE.running, output: captured() }))
    })

    signal.addEventListener("abort", onAbort, { once: true })
    const stopData = child.onData((stream, chunk) => {
      ;(stream === "stdout" ? stdout : stderr).append(chunk)
      if (options.fullOutput !== undefined) full.append(chunk)
      live?.write(stream, chunk)
    })
    const sandboxed = invocation.executable === BUBBLEWRAP_PATH
    const stopError = child.onSpawnError(() =>
      finish(() =>
        reject(
          sandboxed
            ? sandboxUnavailable("missing")
            : toolFault("The shell command could not be started.", "Command failed")
        )
      )
    )
    const stopExit = child.onExit((exit) =>
      finish(() => {
        if (exit.kind === PROCESS_EXIT.signal) {
          reject(new Error(`The shell stopped unexpectedly (${exit.signal}).`))
          return
        }
        const sandboxFailure =
          sandboxed && exit.code !== 0 ? bubblewrapFailure(stderr.text()) : undefined
        if (sandboxFailure !== undefined) {
          reject(sandboxUnavailable(sandboxFailure))
          return
        }
        const denial = sandboxDenialNote(policy, stderr.text())
        const output = [
          captured(),
          ...(exit.code === 0 ? [] : [`[exit code: ${exit.code}]`]),
          ...(denial === undefined ? [] : [denial])
        ]
          .filter((part) => part.length > 0)
          .join("\n")
        if (exit.code !== 0 && options.fullOutput === undefined) {
          reject(toolRefusal(output || "(no output)", `Exit ${exit.code}`))
          return
        }
        resolve({
          state: COMMAND_STATE.exited,
          output: output || "(no output)",
          exitCode: exit.code,
          stdoutBytes: stdout.totalBytes,
          stderrBytes: stderr.totalBytes,
          ...(options.fullOutput === undefined ? {} : { fullOutput: full.bytes() }),
          fullOutputTruncated: full.totalBytes > MAX_ARTIFACT_BYTES
        })
      })
    )
    if (signal.aborted) onAbort()
  })
}
