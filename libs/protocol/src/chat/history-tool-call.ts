import { Schema } from "effect"
import { withExtras } from "../common/schema.js"
import { GmailSendSchema, ToolDataSchema, ToolFaceFields, ToolRetrySchema } from "./tool-face.js"

export const TOOL_CALL_STARTED = { unrecorded: "unrecorded", at: "at" } as const
export const TOOL_CALL_RESULT = { unshown: "unshown", shown: "shown" } as const
export const TOOL_DURATION = { untimed: "untimed", timed: "timed" } as const
export const TOOL_CALL_STATUS = { open: "open", settled: "settled" } as const

export const ToolCallStatusSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TOOL_CALL_STATUS.open) }),
  Schema.Struct({
    kind: Schema.Literal(TOOL_CALL_STATUS.settled),
    is_error: Schema.Boolean,
    retry: ToolRetrySchema,
    duration: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(TOOL_DURATION.untimed) }),
      Schema.Struct({ kind: Schema.Literal(TOOL_DURATION.timed), ms: Schema.Number })
    ])
  })
])

export const HistoryToolCallSchema = withExtras({
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
  ...ToolFaceFields,
  started: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_CALL_STARTED.unrecorded) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_CALL_STARTED.at), at: Schema.Number })
  ]),
  result: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_CALL_RESULT.unshown) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_CALL_RESULT.shown), text: Schema.String })
  ]),
  status: ToolCallStatusSchema,
  gmail_send: GmailSendSchema,
  data: ToolDataSchema
})

export type ToolCallStarted = (typeof HistoryToolCallSchema.Type)["started"]
export type ToolCallResult = (typeof HistoryToolCallSchema.Type)["result"]
export type ToolDuration = Extract<
  typeof ToolCallStatusSchema.Type,
  { readonly kind: typeof TOOL_CALL_STATUS.settled }
>["duration"]
export type ToolCallStatus = typeof ToolCallStatusSchema.Type
export type HistoryToolCall = typeof HistoryToolCallSchema.Type
