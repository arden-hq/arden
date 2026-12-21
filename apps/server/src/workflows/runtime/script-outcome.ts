import { CHANGE_ENTRY_OUTCOME, type ChatImageInput } from "@arden-hq/protocol/chat"
import { ReceiptOutcomeSchema } from "@arden-hq/protocol/effect/chat"
import { Schema } from "effect"

import { UNCONFIRMED_CHANGE_GUIDANCE } from "../../execution/tool-effect.js"
import type { CodeModeOutcome } from "./code-mode-runtime.js"
import type { ScriptAgentChildAttemptEvent, ScriptAgentMode } from "./contract.js"
import type { ScriptProgressStatus, ScriptProgressTool } from "./nested-trace.js"
import type { ScriptDecision, ScriptDeliverable, ScriptSubcallStats } from "./script-rlm.js"

export const SCRIPT_ENVELOPE_STATUS = {
  succeeded: "succeeded",
  failed: "failed"
} as const

const ScriptEnvelopeSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal(SCRIPT_ENVELOPE_STATUS.succeeded),
    value: Schema.Json,
    logs: Schema.Array(Schema.String),
    phases: Schema.Array(Schema.String)
  }),
  Schema.Struct({
    status: Schema.Literal(SCRIPT_ENVELOPE_STATUS.failed),
    error: Schema.Struct({
      code: Schema.Literals([
        "coordinator_failed",
        "agent_failed",
        "cancelled",
        "timed_out",
        "budget_exhausted",
        "internal"
      ] as const),
      message: Schema.String,
      retryable: Schema.Boolean,
      preview: Schema.optionalKey(Schema.String),
      line: Schema.optionalKey(Schema.Number)
    }),
    logs: Schema.Array(Schema.String),
    phases: Schema.Array(Schema.String)
  })
]).pipe(Schema.toTaggedUnion("status"))
export const isScriptEnvelope = Schema.is(ScriptEnvelopeSchema)

export interface ScriptProgressAgent {
  readonly reused_tool_call_id: string | null
  readonly key: string
  readonly phase_id: string | null
  readonly child_attempts: ReadonlyArray<ScriptAgentChildAttemptEvent>
  readonly index: number
  readonly label: string
  readonly phase: string
  readonly mode: ScriptAgentMode
  readonly status: ScriptProgressStatus
}

export interface ScriptProgress {
  readonly phase_entries?: ReadonlyArray<{ readonly id: string; readonly title: string }>
  readonly phases: ReadonlyArray<string>
  readonly agents: ReadonlyArray<ScriptProgressAgent>
  readonly tools: ReadonlyArray<ScriptProgressTool>
  readonly decisions: ReadonlyArray<ScriptDecision>
  readonly decisionCount?: number
  readonly subcalls?: ScriptSubcallStats
  readonly deliverables?: ReadonlyArray<ScriptDeliverable>
  readonly repl_reset?: string
}

export const SCRIPT_OUTCOME_STATUS = { completed: "completed", failed: "failed" } as const

export type ScriptOutcome =
  | {
      readonly status: typeof SCRIPT_OUTCOME_STATUS.completed
      readonly phase_entries: NonNullable<ScriptProgress["phase_entries"]>
      readonly value: Schema.Json
      readonly calls: ReadonlyArray<string>
      readonly tools: ReadonlyArray<ScriptProgressTool>
      readonly logs: ReadonlyArray<string>
      readonly phases: ReadonlyArray<string>
      readonly deliverables: ReadonlyArray<ScriptDeliverable>
      readonly subcalls?: ScriptSubcallStats
      readonly images?: ReadonlyArray<ChatImageInput>
      readonly repl_reset?: string
    }
  | {
      readonly status: typeof SCRIPT_OUTCOME_STATUS.failed
      readonly error: ScriptError
      readonly tools: ReadonlyArray<ScriptProgressTool>
      readonly calls: ReadonlyArray<string>
      readonly logs: ReadonlyArray<string>
      readonly phases: ReadonlyArray<string>
      readonly phase_entries?: NonNullable<ScriptProgress["phase_entries"]>
      readonly agents: ReadonlyArray<ScriptProgressAgent>
      readonly deliverables?: ReadonlyArray<ScriptDeliverable>
      readonly subcalls?: ScriptSubcallStats
      readonly repl_reset?: string
    }

export interface ScriptError {
  readonly code:
    | "coordinator_failed"
    | "agent_failed"
    | "cancelled"
    | "timed_out"
    | "budget_exhausted"
    | "internal"
  readonly message: string
  readonly retryable: boolean
  readonly preview?: string
}

const hasOutcome = Schema.is(Schema.Struct({ call_outcome: ReceiptOutcomeSchema }))
const MAX_RECOVERY_CALLS = 12

const describeCalls = (calls: ReadonlyArray<string>): string => {
  const shown = calls.slice(0, MAX_RECOVERY_CALLS)
  const rest = calls.length - shown.length
  return shown.join(", ") + (rest > 0 ? ` and ${rest} more` : "")
}

const scriptEffects = (tools: Iterable<ScriptProgressTool>) => {
  const confirmed: Array<string> = []
  const uncertain: Array<string> = []
  const failed: Array<string> = []
  let index = 0
  for (const tool of tools) {
    index++
    if (!tool.changes_state) continue
    const outcome = hasOutcome(tool.change_evidence)
      ? tool.change_evidence.call_outcome
      : CHANGE_ENTRY_OUTCOME.unknown
    const call = `${tool.name} (#${index})`
    switch (outcome) {
      case CHANGE_ENTRY_OUTCOME.applied:
        confirmed.push(call)
        break
      case CHANGE_ENTRY_OUTCOME.unknown:
      case CHANGE_ENTRY_OUTCOME.unconfirmed:
        uncertain.push(call)
        break
      case CHANGE_ENTRY_OUTCOME.noOp:
        break
      case CHANGE_ENTRY_OUTCOME.failed:
        failed.push(call)
        break
    }
  }
  return { confirmed, uncertain, failed }
}

export const scriptChangeNote = (tools: Iterable<ScriptProgressTool>): string | undefined => {
  const { uncertain, failed } = scriptEffects(tools)
  if (uncertain.length === 0 && failed.length === 0) return undefined
  const lines: string[] = []
  if (failed.length > 0) lines.push(`Failed calls include ${describeCalls(failed)}.`)
  if (uncertain.length > 0) {
    lines.push(`No independent confirmation for ${describeCalls(uncertain)}.`)
    lines.push(UNCONFIRMED_CHANGE_GUIDANCE)
  } else {
    lines.push(
      "Use the service response to check what changed. If it leaves the outcome unclear, check the affected records before claiming success or retrying."
    )
  }
  return lines.join(" ")
}

export const scriptRecoveryNote = (tools: Iterable<ScriptProgressTool>): string | undefined => {
  const { confirmed, uncertain } = scriptEffects(tools)
  if (confirmed.length === 0 && uncertain.length === 0) return undefined
  const lines: string[] = []
  if (confirmed.length > 0) {
    lines.push(`Confirmed changes from ${describeCalls(confirmed)}. Do not repeat them.`)
  }
  if (uncertain.length > 0) {
    lines.push(`Check ${describeCalls(uncertain)} before retrying. Their effects are unconfirmed.`)
  }
  return lines.join("\n")
}

export const withScriptEffects = (
  error: ScriptError,
  tools: Iterable<ScriptProgressTool>
): ScriptError => {
  const note = scriptRecoveryNote(tools)
  return note === undefined
    ? error
    : { ...error, message: `${error.message}\n${note}`, retryable: false }
}

export const renderScriptDeliverables = (
  deliverables: ReadonlyArray<ScriptDeliverable>
): string | undefined =>
  deliverables.length === 0
    ? undefined
    : [
        "Delivered outputs (saved in full; read slices inside code_mode with blob.info/read/lines/grep instead of repeating them):",
        ...deliverables.map(
          (deliverable) =>
            `- ${deliverable.ref}: ${JSON.stringify(deliverable.title)}, ${deliverable.bytes} bytes, ${deliverable.lines} lines`
        )
      ].join("\n")

export const optionalBoundedText = (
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

export const toolFailure = (
  message: string,
  preview?: string,
  toolCalls?: number
): {
  readonly kind: "script_tool_result"
  readonly status: "failed"
  readonly message: string
  readonly preview?: string
  readonly toolCalls?: number
} => ({
  kind: "script_tool_result",
  status: "failed",
  message,
  ...(preview === undefined ? {} : { preview }),
  ...(toolCalls === undefined ? {} : { toolCalls })
})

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
export const scriptFailure = (
  reason: keyof typeof SCRIPT_FAILURES
): { readonly code: ScriptError["code"]; readonly retryable: boolean } => SCRIPT_FAILURES[reason]
