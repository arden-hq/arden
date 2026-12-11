import type {
  HeadlessRunEvent,
  RunDetail,
  RunTerminalResult,
  SubmittedRun
} from "@arden-hq/headless"
import { CONTEXT_SIZE, stripBubbleBreaks } from "@arden-hq/protocol/chat"
import {
  PROVIDER_COST,
  RUN_CLIENT,
  RUN_FAILURE,
  RUN_MODEL,
  RUN_REASONING,
  RUN_RESULT,
  RUN_STATUS,
  RUN_STOP_REASON,
  runHasEnded
} from "@arden-hq/protocol/runs"
import type { CliDependencies, CliOutputFormat } from "./command.js"
import { progressLines } from "./terminal.js"

export type { CliOutputFormat }

export type ReceiptStatus =
  | "completed"
  | "submitted"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "timed_out"

export interface CommandReceiptError {
  readonly code: string
  readonly message: string
}

export interface DeclinedRequest {
  readonly kind: "approval" | "connection"
  readonly tool_id: string
  readonly name: string
}

interface ReceiptResult {
  readonly text: string
  readonly data: RunTerminalResult["data"]
  readonly usage: {
    readonly prompt: number
    readonly completion: number
    readonly total: number
    readonly cache_read: number
    readonly cache_write: number
    readonly cost?: number
  }
  readonly cost?: number
  readonly duration_ms: number
  readonly tool_time_ms: number
  readonly steps: number
  readonly last_input_tokens: number | null
}

export interface CommandReceiptV1 {
  readonly version: 1
  readonly type: "command_receipt"
  readonly command: "run" | "wait"
  readonly status: ReceiptStatus
  readonly exit_code: number
  readonly run_id: string | null
  readonly session_id: string | null
  readonly client_id: string | null
  readonly run_status: RunDetail["status"] | null
  readonly model_id: string | null
  readonly reasoning_effort: string | null
  readonly result: ReceiptResult | null
  readonly error: CommandReceiptError | null
  readonly declined: ReadonlyArray<DeclinedRequest>
}

export interface ReceiptIdentity {
  readonly runId: string | null
  readonly sessionId: string | null
  readonly clientId: string | null
}

export const noIdentity: ReceiptIdentity = { runId: null, sessionId: null, clientId: null }

export const failedReceipt = (
  command: CommandReceiptV1["command"],
  error: CommandReceiptError,
  input: {
    readonly identity?: ReceiptIdentity
    readonly status?: ReceiptStatus
    readonly exitCode?: number
    readonly declined?: ReadonlyArray<DeclinedRequest>
  } = {}
): CommandReceiptV1 => {
  const identity = input.identity ?? noIdentity
  return {
    version: 1,
    type: "command_receipt",
    command,
    status: input.status ?? "failed",
    exit_code: input.exitCode ?? 1,
    run_id: identity.runId,
    session_id: identity.sessionId,
    client_id: identity.clientId,
    run_status: null,
    model_id: null,
    reasoning_effort: null,
    result: null,
    error,
    declined: input.declined ?? []
  }
}

export const submittedReceipt = (run: SubmittedRun): CommandReceiptV1 => ({
  version: 1,
  type: "command_receipt",
  command: "run",
  status: "submitted",
  exit_code: 0,
  run_id: run.runId,
  session_id: run.sessionId,
  client_id: run.clientId,
  run_status: null,
  model_id: null,
  reasoning_effort: null,
  result: null,
  error: null,
  declined: []
})

export const invalidInputReceipt = (
  command: CommandReceiptV1["command"],
  message: string
): CommandReceiptV1 => failedReceipt(command, { code: "invalid_input", message }, { exitCode: 2 })

const receiptResult = (result: RunTerminalResult): ReceiptResult => {
  const cost = result.usage.cost.kind === PROVIDER_COST.reported ? result.usage.cost.usd : undefined
  const priced = cost === undefined ? {} : { cost }
  return {
    text: result.text,
    data: result.data,
    usage: {
      prompt: result.usage.prompt,
      completion: result.usage.completion,
      total: result.usage.total,
      cache_read: result.usage.cache_read,
      cache_write: result.usage.cache_write,
      ...priced
    },
    ...priced,
    duration_ms: result.duration_ms,
    tool_time_ms: result.tool_time_ms,
    steps: result.steps,
    last_input_tokens:
      result.context.kind === CONTEXT_SIZE.measured ? result.context.input_tokens : null
  }
}

export const receiptFromRun = (
  command: CommandReceiptV1["command"],
  detail: RunDetail,
  declined: ReadonlyArray<DeclinedRequest>
): CommandReceiptV1 => {
  const ended = runHasEnded(detail)
  const result =
    ended && detail.result.kind !== RUN_RESULT.none ? receiptResult(detail.result.result) : null
  const base = {
    version: 1,
    type: "command_receipt",
    command,
    run_id: detail.run_id,
    session_id: detail.session_id,
    client_id: detail.client.kind === RUN_CLIENT.client ? detail.client.client_id : null,
    run_status: detail.status,
    model_id: detail.model.kind === RUN_MODEL.model ? detail.model.model_id : null,
    reasoning_effort:
      detail.reasoning.kind === RUN_REASONING.effort ? detail.reasoning.effort : null,
    declined
  } as const
  if (detail.status === RUN_STATUS.completed && result !== null)
    return { ...base, status: "completed", exit_code: 0, result, error: null }
  const stopReason =
    ended && detail.stop_reason.kind === RUN_STOP_REASON.stated ? detail.stop_reason.reason : null
  const failure =
    ended && detail.failure.kind === RUN_FAILURE.failed
      ? { code: detail.failure.code, message: detail.failure.message }
      : null
  const error = failure ?? {
    code: detail.status === RUN_STATUS.completed ? "missing_result" : detail.status,
    message:
      stopReason ??
      (detail.status === RUN_STATUS.completed
        ? "Arden finished without returning an answer"
        : `Run ended with status ${detail.status}`)
  }
  return {
    ...base,
    status:
      detail.status === RUN_STATUS.cancelled || detail.status === RUN_STATUS.interrupted
        ? detail.status
        : "failed",
    exit_code: 1,
    result: null,
    error
  }
}

export const progressWriter = (
  dependencies: CliDependencies,
  output: CliOutputFormat
): ((identity: ReceiptIdentity, event: HeadlessRunEvent) => void) => {
  const lineOf = progressLines()
  return (identity, event) => {
    if (output === "jsonl") {
      dependencies.writeStderr(
        `${JSON.stringify({
          version: 1,
          type: "run_event",
          run_id: identity.runId,
          session_id: identity.sessionId,
          event: event.data
        })}\n`
      )
      return
    }
    const line = output === "text" ? lineOf(event) : undefined
    if (line !== undefined) dependencies.writeStderr(`arden: ${line}\n`)
  }
}

export const writeReceipt = (
  dependencies: CliDependencies,
  output: CliOutputFormat,
  receipt: CommandReceiptV1
): number => {
  if (output !== "text") {
    dependencies.writeStdout(`${JSON.stringify(receipt)}\n`)
    return receipt.exit_code
  }
  if (receipt.status === "submitted" && receipt.run_id !== null) {
    dependencies.writeStdout(`${receipt.run_id}\n`)
    dependencies.writeStderr(
      `arden: the Run goes on in Arden; follow it with: arden wait ${receipt.run_id}\n`
    )
  } else if (receipt.status === "completed" && receipt.result !== null) {
    const text = stripBubbleBreaks(receipt.result.text)
    if (text.length > 0) dependencies.writeStdout(text.endsWith("\n") ? text : `${text}\n`)
  } else if (receipt.error !== null) {
    dependencies.writeStderr(`arden: ${receipt.error.message}\n`)
  }
  return receipt.exit_code
}
