import { SERVER_EVENT_TYPE } from "../../common/event-types.js"
import { Schema } from "effect"
import { event } from "../../common/schema.js"
import { ContentStartSchema, MessageClosureSchema, StreamRecordSchema } from "./text.js"

export const ReasoningMessageStartEventSchema = event(SERVER_EVENT_TYPE.reasoningMessageStart, {
  message_id: Schema.String,
  record: StreamRecordSchema
})

export const ReasoningMessageContentEventSchema = event(SERVER_EVENT_TYPE.reasoningMessageContent, {
  message_id: Schema.String,
  delta: Schema.String
})

export const ReasoningMessageEndEventSchema = event(SERVER_EVENT_TYPE.reasoningMessageEnd, {
  message_id: Schema.String,
  closure: MessageClosureSchema,
  content_start: ContentStartSchema
})

export const reasoningStreamEventSchemas = [
  ReasoningMessageStartEventSchema,
  ReasoningMessageContentEventSchema,
  ReasoningMessageEndEventSchema
] as const

export type ReasoningMessageStartEvent = typeof ReasoningMessageStartEventSchema.Type
export type ReasoningMessageContentEvent = typeof ReasoningMessageContentEventSchema.Type
export type ReasoningMessageEndEvent = typeof ReasoningMessageEndEventSchema.Type
export type ReasoningStreamEvent = (typeof reasoningStreamEventSchemas)[number]["Type"]
