import { Schema } from "effect"
import { NonNegativeIntSchema, withExtras } from "../common/schema.js"
import { ChatUpdateSchema, CommunicationEnvelopeSchema } from "./communication-schema.js"
import { HistoryToolCallSchema, ToolCallStatusSchema } from "./history-tool-call.js"
import { AgentResultSchema, interactionSenderFields } from "./interaction.js"
import {
  chatIdentifier,
  chatMessage,
  ImageDataSchema,
  ImageMediaTypeSchema,
  ServedImageDataSchema
} from "./schema-fields.js"
import { TOOL_EXECUTION, ToolDataSchema } from "./tool-face.js"

export { IMAGE_MEDIA_TYPE, type ImageMediaType } from "@arden-hq/std/message-vocabulary"

export const CONTEXT_TEXT = { empty: "empty", text: "text" } as const
export const TEXT_PHASE = {
  unmarked: "unmarked",
  commentary: "commentary",
  finalAnswer: "final_answer"
} as const
export const OUTPUT_PART = {
  reasoning: "reasoning",
  text: "text",
  toolCall: "tool_call"
} as const
export const CONTEXT_BLOCK = "context"
export const MESSAGE_CLIENT = { untracked: "untracked", tracked: "tracked" } as const
export const STEER_STAMP = { unstamped: "unstamped", stamped: "stamped" } as const
export const QUESTION_ANSWER_ROW = { none: "none", answer: "answer" } as const
export const SENT_FROM = { typed: "typed", surface: "surface" } as const
export const FORWARDED_FROM = { original: "original", forwarded: "forwarded" } as const
export const FROM_CHAT = { direct: "direct", handedOver: "handed_over" } as const
export const CONNECTION_ROW = { none: "none", answered: "answered" } as const
export const COMMUNICATION_ROW = { none: "none", letter: "letter" } as const
export const UPDATE_ROW = { none: "none", update: "update" } as const
export const AGENT_RESULT_ROW = { none: "none", report: "report" } as const
export const AUTOMATION_ROW = { none: "none", automation: "automation" } as const
export const REASONING_ROW = { none: "none", reasoned: "reasoned" } as const
export const CHAT_SENT_FROM = {
  visualization: "visualization",
  answer: "answer",
  cli: "cli"
} as const
export const CONNECTION_ARRIVAL = { connected: "connected", declined: "declined" } as const
export const CONTEXT_LIMIT = { unresolved: "unresolved", resolved: "resolved" } as const
export const CONTEXT_MODEL = { unselected: "unselected", selected: "selected" } as const

export const ContextBlockSchema = withExtras({
  type: Schema.Literal("context"),
  content_type: Schema.String,
  content: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(CONTEXT_TEXT.empty) }),
    Schema.Struct({ kind: Schema.Literal(CONTEXT_TEXT.text), text: Schema.String })
  ]),
  metadata: Schema.Record(Schema.String, Schema.String)
})

export const ChatHandoffSourceSchema = Schema.Struct({
  session_id: Schema.NonEmptyString,
  session_ref: Schema.NonEmptyString
})

export const ChatForwardedSourceSchema = Schema.Struct({
  ...ChatHandoffSourceSchema.fields,
  message_id: Schema.NonEmptyString
})

export const ChatSentFromSchema = Schema.Literals(Object.values(CHAT_SENT_FROM))

export const ConnectionArrivalSchema = Schema.Struct({
  tool_call_id: Schema.NonEmptyString,
  server: Schema.NonEmptyString,
  outcome: Schema.Literals(Object.values(CONNECTION_ARRIVAL)),
  offered_at: Schema.NonEmptyString,
  at: Schema.NonEmptyString
})

export const ChatCaptureViaSchema = Schema.Literals(["quick", "phone"] as const)

export const ReplyContextSchema = Schema.Struct({
  message_id: chatIdentifier,
  role: Schema.Literals(["user", "assistant"] as const),
  content: chatMessage
})

export const ChatImageSchema = Schema.Struct({
  type: Schema.Literal("image"),
  media_type: ImageMediaTypeSchema,
  data: ImageDataSchema
})

const HistoryImageSchema = Schema.Struct({
  type: Schema.Literal("image"),
  media_type: ImageMediaTypeSchema,
  data: ServedImageDataSchema
})

const OutputTextPhaseSchema = Schema.Literals([
  TEXT_PHASE.unmarked,
  TEXT_PHASE.commentary,
  TEXT_PHASE.finalAnswer
])

const HistoryAssistantOutputPartSchema = Schema.Union([
  withExtras({
    type: Schema.Literal(OUTPUT_PART.reasoning),
    text: Schema.NonEmptyString,
    source_index: NonNegativeIntSchema
  }),
  withExtras({
    type: Schema.Literal(OUTPUT_PART.text),
    text: Schema.NonEmptyString,
    phase: OutputTextPhaseSchema,
    source_index: NonNegativeIntSchema
  }),
  withExtras({
    type: Schema.Literal(OUTPUT_PART.toolCall),
    tool_call_id: Schema.NonEmptyString,
    execution: Schema.Literals(Object.values(TOOL_EXECUTION)),
    source_index: NonNegativeIntSchema
  })
])

const ForwardedFromSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(FORWARDED_FROM.original) }),
  Schema.Struct({
    kind: Schema.Literal(FORWARDED_FROM.forwarded),
    ...ChatForwardedSourceSchema.fields
  })
])

const AutomationRowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_ROW.none) }),
  Schema.Struct({
    kind: Schema.Literal(AUTOMATION_ROW.automation),
    task_id: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    prompt: Schema.NonEmptyString,
    context_mode: Schema.Literals(["fresh", "continue", "fork"] as const)
  })
])

const MessageClientSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MESSAGE_CLIENT.untracked) }),
  Schema.Struct({ kind: Schema.Literal(MESSAGE_CLIENT.tracked), client_id: Schema.String })
])

const SteerStampSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STEER_STAMP.unstamped) }),
  Schema.Struct({ kind: Schema.Literal(STEER_STAMP.stamped), at: Schema.String })
])

const baseFields = {
  message_id: Schema.String,
  turn_id: Schema.NonEmptyString,
  content: Schema.String,
  seq: Schema.Int,
  created_at: Schema.String,
  client: MessageClientSchema,
  applied: SteerStampSchema,
  context: Schema.Array(ContextBlockSchema),
  reply_to: Schema.Array(ReplyContextSchema),
  compact: Schema.Boolean
}

const QuestionAnswerRowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(QUESTION_ANSWER_ROW.none) }),
  Schema.Struct({
    kind: Schema.Literal(QUESTION_ANSWER_ROW.answer),
    question_id: Schema.NonEmptyString
  })
])

export const SentFromSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SENT_FROM.typed) }),
  Schema.Struct({ kind: Schema.Literal(SENT_FROM.surface), surface: ChatSentFromSchema })
])

const FromChatSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(FROM_CHAT.direct) }),
  Schema.Struct({
    kind: Schema.Literal(FROM_CHAT.handedOver),
    ...ChatHandoffSourceSchema.fields
  })
])

const ConnectionRowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONNECTION_ROW.none) }),
  Schema.Struct({
    kind: Schema.Literal(CONNECTION_ROW.answered),
    arrival: ConnectionArrivalSchema
  })
])

const CommunicationRowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMMUNICATION_ROW.none) }),
  Schema.Struct({
    kind: Schema.Literal(COMMUNICATION_ROW.letter),
    envelope: CommunicationEnvelopeSchema
  })
])

const UpdateRowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(UPDATE_ROW.none) }),
  Schema.Struct({ kind: Schema.Literal(UPDATE_ROW.update), update: ChatUpdateSchema })
])

const AgentResultRowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(AGENT_RESULT_ROW.none) }),
  Schema.Struct({ kind: Schema.Literal(AGENT_RESULT_ROW.report), result: AgentResultSchema })
])

const ReasoningRowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(REASONING_ROW.none) }),
  Schema.Struct({ kind: Schema.Literal(REASONING_ROW.reasoned), text: Schema.String })
])

const interactionFields = {
  ...baseFields,
  role: Schema.Literal("interaction"),
  forwarded_from: ForwardedFromSchema,
  from_chat: FromChatSchema,
  connection: ConnectionRowSchema,
  communication: CommunicationRowSchema,
  update: UpdateRowSchema,
  agent_result: AgentResultRowSchema,
  automation: AutomationRowSchema
}

const HistoryUserMessageSchema = withExtras({
  ...baseFields,
  role: Schema.Literal("user"),
  images: Schema.Array(HistoryImageSchema),
  question_answer: QuestionAnswerRowSchema,
  sent_from: SentFromSchema,
  forwarded_from: ForwardedFromSchema
})

const HistoryInteractionMessageSchema = Schema.Union([
  withExtras({ ...interactionFields, ...interactionSenderFields[0] }),
  withExtras({ ...interactionFields, ...interactionSenderFields[1] })
])

const HistoryAssistantMessageSchema = withExtras({
  ...baseFields,
  role: Schema.Literal("assistant"),
  tool_calls: Schema.Array(HistoryToolCallSchema),
  output_parts: Schema.Array(HistoryAssistantOutputPartSchema),
  reasoning: ReasoningRowSchema,
  automation: AutomationRowSchema
})

const HistoryToolMessageSchema = withExtras({
  ...baseFields,
  role: Schema.Literal("tool"),
  tool_call_id: Schema.String,
  status: ToolCallStatusSchema,
  data: ToolDataSchema
})

export const HistoryMessageSchema = Schema.Union([
  HistoryUserMessageSchema,
  HistoryInteractionMessageSchema,
  HistoryAssistantMessageSchema,
  HistoryToolMessageSchema
])

export const ContextBudgetSnapshotSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(CONTEXT_LIMIT.unresolved),
    model: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(CONTEXT_MODEL.unselected) }),
      Schema.Struct({ kind: Schema.Literal(CONTEXT_MODEL.selected), model_id: Schema.String })
    ]),
    input_tokens: Schema.Int,
    message_count: Schema.Int
  }),
  Schema.Struct({
    kind: Schema.Literal(CONTEXT_LIMIT.resolved),
    model: Schema.String,
    hard_limit: Schema.Int,
    compaction_trigger: Schema.Int,
    input_tokens: Schema.Int,
    message_count: Schema.Int
  })
])

export type ContextText = (typeof ContextBlockSchema.Type)["content"]
export type HistoryContextBlock = typeof ContextBlockSchema.Type
export type AssistantTextPhase = typeof TEXT_PHASE.commentary | typeof TEXT_PHASE.finalAnswer
export type OutputTextPhase = typeof OutputTextPhaseSchema.Type
export type HistoryAssistantOutputPart = typeof HistoryAssistantOutputPartSchema.Type
export type MessageClient = typeof MessageClientSchema.Type
export type SteerStamp = typeof SteerStampSchema.Type
export type QuotedMessage = typeof ReplyContextSchema.Type
export type QuestionAnswerRow = typeof QuestionAnswerRowSchema.Type
export type SentFrom = typeof SentFromSchema.Type
export type ForwardedFrom = typeof ForwardedFromSchema.Type
export type FromChat = typeof FromChatSchema.Type
export type ConnectionRow = typeof ConnectionRowSchema.Type
export type CommunicationRow = typeof CommunicationRowSchema.Type
export type UpdateRow = typeof UpdateRowSchema.Type
export type AgentResultRow = typeof AgentResultRowSchema.Type
export type AutomationRow = typeof AutomationRowSchema.Type
export type ReasoningRow = typeof ReasoningRowSchema.Type
export type HistoryImage = typeof HistoryImageSchema.Type
export type ChatSentFrom = typeof ChatSentFromSchema.Type
export type ChatCaptureVia = typeof ChatCaptureViaSchema.Type
export type ConnectionArrivalOutcome = (typeof CONNECTION_ARRIVAL)[keyof typeof CONNECTION_ARRIVAL]
export type ConnectionArrival = typeof ConnectionArrivalSchema.Type
export type ContextBudgetSnapshot = typeof ContextBudgetSnapshotSchema.Type
export type HistoryUserMessage = typeof HistoryUserMessageSchema.Type
export type HistoryInteractionMessage = typeof HistoryInteractionMessageSchema.Type
export type HistoryAssistantMessage = typeof HistoryAssistantMessageSchema.Type
export type HistoryToolMessage = typeof HistoryToolMessageSchema.Type
export type HistoryMessage = typeof HistoryMessageSchema.Type
