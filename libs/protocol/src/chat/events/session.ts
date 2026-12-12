import { SERVER_EVENT_TYPE } from "../../common/event-types.js"
import { Schema } from "effect"
import {
  SessionFocusSchema,
  TodoListItemSchema,
  event,
  sessionEvent,
  NonNegativeIntSchema
} from "../../common/schema.js"
import { MessageReactionSchema } from "../reactions.js"

export const COMPACTION_OUTCOME = {
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "cancelled"
} as const

export const TODO_EXPLANATION = { none: "none", given: "given" } as const

export const MessageIngestedEventSchema = event(SERVER_EVENT_TYPE.messageIngested, {
  client_id: Schema.String,
  run_id: Schema.String
})

export const TranscriptChangedEventSchema = event(SERVER_EVENT_TYPE.transcriptChanged, {})

export const MessageReactionsUpdatedEventSchema = event(SERVER_EVENT_TYPE.messageReactionsUpdated, {
  message_id: Schema.String,
  reactions: Schema.Array(MessageReactionSchema)
})

export const CompactionStartedEventSchema = event(SERVER_EVENT_TYPE.compactionStarted, {
  run_id: Schema.String,
  compaction_id: Schema.String,
  messages_before: NonNegativeIntSchema
})

export const CompactionFinishedEventSchema = event(SERVER_EVENT_TYPE.compactionFinished, {
  run_id: Schema.String,
  compaction_id: Schema.String,
  outcome: Schema.Literals(Object.values(COMPACTION_OUTCOME)),
  messages_before: NonNegativeIntSchema,
  messages_after: NonNegativeIntSchema
}).check(
  Schema.makeFilter((event) => {
    if (
      event.outcome === COMPACTION_OUTCOME.succeeded &&
      event.messages_after < event.messages_before
    ) {
      return undefined
    }
    if (
      event.outcome !== COMPACTION_OUTCOME.succeeded &&
      event.messages_after === event.messages_before
    ) {
      return undefined
    }
    return {
      path: ["messages_after"],
      issue:
        event.outcome === COMPACTION_OUTCOME.succeeded
          ? "must be less than messages_before after successful compaction"
          : "must equal messages_before when compaction does not succeed"
    }
  })
)

export const FocusUpdatedEventSchema = sessionEvent(SERVER_EVENT_TYPE.focusUpdated, Schema.String, {
  focus: SessionFocusSchema
})

export const FocusClearedEventSchema = sessionEvent(
  SERVER_EVENT_TYPE.focusCleared,
  Schema.String,
  {}
)

const TodoExplanationSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TODO_EXPLANATION.none) }),
  Schema.Struct({ kind: Schema.Literal(TODO_EXPLANATION.given), text: Schema.String })
])

export const TodoUpdatedEventSchema = event(SERVER_EVENT_TYPE.todoUpdated, {
  run_id: Schema.String,
  tool_call_id: Schema.String,
  explanation: TodoExplanationSchema,
  items: Schema.Array(TodoListItemSchema)
})

export const sessionStateEventSchemas = [
  MessageIngestedEventSchema,
  TranscriptChangedEventSchema,
  MessageReactionsUpdatedEventSchema,
  CompactionStartedEventSchema,
  CompactionFinishedEventSchema,
  FocusUpdatedEventSchema,
  FocusClearedEventSchema,
  TodoUpdatedEventSchema
] as const

export type TodoExplanation = typeof TodoExplanationSchema.Type
