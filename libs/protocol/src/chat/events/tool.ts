import { SERVER_EVENT_TYPE } from "../../common/event-types.js"
import { Schema } from "effect"
import { event } from "../../common/schema.js"
import {
  GmailSendSchema,
  ToolDataSchema,
  ToolExecutionSchema,
  ToolFaceFields,
  ToolKindSchema,
  ToolRetrySchema
} from "../tool-face.js"

export const TOOL_OUTPUT_STREAM = { stdout: "stdout", stderr: "stderr" } as const
export type ToolOutputStream = (typeof TOOL_OUTPUT_STREAM)[keyof typeof TOOL_OUTPUT_STREAM]

export const ToolCallStartEventSchema = event(SERVER_EVENT_TYPE.toolCallStart, {
  tool_call_id: Schema.String,
  tool_call_name: Schema.String,
  ...ToolFaceFields
})

export const ToolCallArgsEventSchema = event(SERVER_EVENT_TYPE.toolCallArgs, {
  tool_call_id: Schema.String,
  delta: Schema.String,
  execution: ToolExecutionSchema
})

export const ToolCallOutputDeltaEventSchema = event(SERVER_EVENT_TYPE.toolCallOutputDelta, {
  tool_call_id: Schema.String,
  delta: Schema.String,
  stream: Schema.Literals(Object.values(TOOL_OUTPUT_STREAM)),
  execution: ToolExecutionSchema
})

export const ToolCallProgressEventSchema = event(SERVER_EVENT_TYPE.toolCallProgress, {
  tool_call_id: Schema.String,
  message: Schema.String,
  data: ToolDataSchema,
  execution: ToolExecutionSchema
})

export const ToolCallWaitingEventSchema = event(SERVER_EVENT_TYPE.toolCallWaiting, {
  tool_call_id: Schema.String,
  execution: ToolExecutionSchema
})

export const ToolCallEndEventSchema = event(SERVER_EVENT_TYPE.toolCallEnd, {
  tool_call_id: Schema.String,
  execution: ToolExecutionSchema
})

export const ToolCallResultEventSchema = event(SERVER_EVENT_TYPE.toolCallResult, {
  tool_call_id: Schema.String,
  name: Schema.String,
  content: Schema.String,
  preview: Schema.String,
  display_name: Schema.String,
  kind: ToolKindSchema,
  is_error: Schema.Boolean,
  retry: ToolRetrySchema,
  duration_ms: Schema.Int,
  data: ToolDataSchema,
  source_refs: Schema.Array(Schema.Unknown),
  gmail_send: GmailSendSchema,
  execution: ToolExecutionSchema
})

export const toolCallEventSchemas = [
  ToolCallStartEventSchema,
  ToolCallArgsEventSchema,
  ToolCallOutputDeltaEventSchema,
  ToolCallProgressEventSchema,
  ToolCallWaitingEventSchema,
  ToolCallEndEventSchema,
  ToolCallResultEventSchema
] as const

export type ToolCallStartEvent = typeof ToolCallStartEventSchema.Type
export type ToolCallArgsEvent = typeof ToolCallArgsEventSchema.Type
export type ToolCallOutputDeltaEvent = typeof ToolCallOutputDeltaEventSchema.Type
export type ToolCallProgressEvent = typeof ToolCallProgressEventSchema.Type
export type ToolCallWaitingEvent = typeof ToolCallWaitingEventSchema.Type
export type ToolCallEndEvent = typeof ToolCallEndEventSchema.Type
export type ToolCallResultEvent = typeof ToolCallResultEventSchema.Type
export type ToolCallEvent = (typeof toolCallEventSchemas)[number]["Type"]
