import { SERVER_EVENT_TYPE } from "../../common/event-types.js"
import { Schema } from "effect"
import { event } from "../../common/schema.js"
import { TEXT_PHASE } from "../history-message-schema.js"

export const STREAM_RECORD = { part: "part", unowned: "unowned" } as const
export const MESSAGE_CLOSURE = { complete: "complete", abandoned: "abandoned" } as const
export const CONTENT_START = { unanchored: "unanchored", anchored: "anchored" } as const

export const StreamRecordSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STREAM_RECORD.part), record_id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(STREAM_RECORD.unowned) })
])

export const MessageClosureSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MESSAGE_CLOSURE.complete), content: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(MESSAGE_CLOSURE.abandoned) })
])

export const ContentStartSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONTENT_START.unanchored) }),
  Schema.Struct({ kind: Schema.Literal(CONTENT_START.anchored), seq: Schema.Int })
])

export const TextMessageStartEventSchema = event(SERVER_EVENT_TYPE.textMessageStart, {
  message_id: Schema.String,
  record: StreamRecordSchema
})

export const TextMessageContentEventSchema = event(SERVER_EVENT_TYPE.textMessageContent, {
  message_id: Schema.String,
  delta: Schema.String
})

export const TextMessageEndEventSchema = event(SERVER_EVENT_TYPE.textMessageEnd, {
  message_id: Schema.String,
  closure: MessageClosureSchema,
  content_start: ContentStartSchema
})

export const TextMessagePhaseEventSchema = event(SERVER_EVENT_TYPE.textMessagePhase, {
  message_id: Schema.String,
  phase: Schema.Literals([TEXT_PHASE.commentary, TEXT_PHASE.finalAnswer])
})

export const textStreamEventSchemas = [
  TextMessageStartEventSchema,
  TextMessageContentEventSchema,
  TextMessageEndEventSchema,
  TextMessagePhaseEventSchema
] as const

export type StreamRecord = typeof StreamRecordSchema.Type
export type MessageClosure = typeof MessageClosureSchema.Type
export type ContentStart = typeof ContentStartSchema.Type
export type TextMessageStartEvent = typeof TextMessageStartEventSchema.Type
export type TextMessageContentEvent = typeof TextMessageContentEventSchema.Type
export type TextMessageEndEvent = typeof TextMessageEndEventSchema.Type
export type TextMessagePhaseEvent = typeof TextMessagePhaseEventSchema.Type
export type TextStreamEvent = (typeof textStreamEventSchemas)[number]["Type"]

export const messageEnd = (
  content: string | undefined
): { readonly closure: MessageClosure; readonly content_start: ContentStart } => ({
  closure:
    content === undefined
      ? { kind: MESSAGE_CLOSURE.abandoned }
      : { kind: MESSAGE_CLOSURE.complete, content },
  content_start: { kind: CONTENT_START.unanchored }
})
