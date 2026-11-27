import { Schema } from "effect"
import { IsoDateTimeStringSchema, withExtras } from "../../common/schema.js"

export const TERMINAL_STATE = { running: "running", exited: "exited" } as const
export const TERMINAL_ACCESS = { sandbox: "sandbox", network: "network", host: "host" } as const
export const TERMINAL_INPUT_STATUS = {
  sent: "sent",
  stdin_closed: "stdin_closed",
  exited: "exited"
} as const

const TerminalExitSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("code"), code: Schema.Int }),
  Schema.Struct({ kind: Schema.Literal("signal"), signal: Schema.String })
])

const terminalFields = {
  id: Schema.Int,
  tool_call_id: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  access: Schema.Literals(Object.values(TERMINAL_ACCESS)),
  tty: Schema.Boolean,
  started_at: IsoDateTimeStringSchema,
  cursor: Schema.Int
}

const RunningSessionTerminalSchema = withExtras({
  ...terminalFields,
  state: Schema.Literal(TERMINAL_STATE.running)
})

const ExitedSessionTerminalSchema = withExtras({
  ...terminalFields,
  state: Schema.Literal(TERMINAL_STATE.exited),
  exit: TerminalExitSchema,
  ended_at: IsoDateTimeStringSchema
})

const SessionTerminalSchema = Schema.Union([
  RunningSessionTerminalSchema,
  ExitedSessionTerminalSchema
])

export const SessionTerminalsResponseSchema = withExtras({
  terminals: Schema.Array(SessionTerminalSchema)
})

export const TerminalOutputResponseSchema = withExtras({
  output: Schema.String,
  start: Schema.Int,
  cursor: Schema.Int
})

export const TerminalInputRequestSchema = Schema.Struct({
  chars: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000))
})

export const TerminalInputResponseSchema = withExtras({
  status: Schema.Literals(Object.values(TERMINAL_INPUT_STATUS))
})

export const TerminalActionResponseSchema = withExtras({
  ok: Schema.Literal(true)
})

export type TerminalAccess = (typeof TERMINAL_ACCESS)[keyof typeof TERMINAL_ACCESS]
export type TerminalInputStatus = (typeof TERMINAL_INPUT_STATUS)[keyof typeof TERMINAL_INPUT_STATUS]
export type TerminalExit = typeof TerminalExitSchema.Type
export type RunningSessionTerminal = typeof RunningSessionTerminalSchema.Type
export type ExitedSessionTerminal = typeof ExitedSessionTerminalSchema.Type
export type SessionTerminal = typeof SessionTerminalSchema.Type
export type SessionTerminalsResponse = typeof SessionTerminalsResponseSchema.Type
export type TerminalOutputResponse = typeof TerminalOutputResponseSchema.Type
export type TerminalActionResponse = typeof TerminalActionResponseSchema.Type
export type TerminalInputRequest = typeof TerminalInputRequestSchema.Type
export type TerminalInputResponse = typeof TerminalInputResponseSchema.Type
