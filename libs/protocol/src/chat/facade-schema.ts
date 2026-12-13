import { Schema } from "effect"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../common/schema.js"
import { ACTIVE_RUN_STATUSES } from "../runs/status.js"
import {
  APPROVAL_REPLY,
  AnswerShapeSchema,
  CANCEL_TARGET,
  ChatCaptureSchema,
  ConnectionResultTextSchema,
  DecisionAskedSchema,
  RelayCommandSchema,
  RequestedApprovalModeSchema,
  ToolDecisionSchema
} from "./request-schema.js"
import { ChatImageSchema, SentFromSchema } from "./history-message-schema.js"
import { HISTORY_WINDOW, TurnWorkViewSchema } from "./history-query-schema.js"
import { ChatDeliverySchema, ChatReceiptStatusSchema, CHAT_RECEIPT_STATUS } from "./schema.js"
import {
  CHAT_QUEUE_LIMIT,
  CHAT_REPLY_QUOTES_MAX,
  chatIdentifier,
  chatMessage,
  ImageDataSchema,
  ImageMediaTypeSchema
} from "./schema-fields.js"

export const RECEIPT_RUN = { none: "none", run: "run" } as const
export const QUEUED_FAILURE = { none: "none", failed: "failed" } as const

const chatResult = Schema.String.check(Schema.isMaxLength(100_000))

export const ActiveRunStatusSchema = Schema.Literals(ACTIVE_RUN_STATUSES)
export type ActiveRunStatus = typeof ActiveRunStatusSchema.Type

const ActiveRunSummarySchema = withExtras({
  run_id: Schema.String,
  turn_id: Schema.String,
  session_id: Schema.String,
  status: ActiveRunStatusSchema,
  created_at: Schema.String,
  updated_at: Schema.String,
  age_seconds: Schema.Number,
  idle_seconds: Schema.Number,
  message_count: Schema.Number,
  pending_injections: Schema.Number,
  approvals_pending: Schema.Number
})
export type ActiveRunSummary = typeof ActiveRunSummarySchema.Type

export const RunsStatusSchema = withExtras({
  observed_at: Schema.String,
  total_retained: Schema.Number,
  active_runs: Schema.Array(ActiveRunSummarySchema)
})
export type RunsStatus = typeof RunsStatusSchema.Type

export const ChatReplyContextSchema = Schema.Struct({
  messageId: chatIdentifier,
  role: Schema.Literals(["user", "assistant"] as const),
  content: chatMessage
})
export type ChatReplyContext = typeof ChatReplyContextSchema.Type

export const chatReplyContexts = (
  replyTo: ChatReplyContext | ReadonlyArray<ChatReplyContext> | undefined
): ReadonlyArray<ChatReplyContext> => {
  if (replyTo === undefined) return []
  return "messageId" in replyTo ? [replyTo] : replyTo
}

const ImageInputSchema = Schema.Struct({ mediaType: ImageMediaTypeSchema, data: ImageDataSchema })
export type ChatImageInput = typeof ImageInputSchema.Type

export const ChatMessageInputSchema = Schema.Struct({
  sessionId: chatIdentifier,
  clientId: chatIdentifier,
  message: chatMessage,
  images: Schema.Array(ImageInputSchema),
  replyTo: Schema.Array(ChatReplyContextSchema).check(Schema.isMaxLength(CHAT_REPLY_QUOTES_MAX)),
  approvalReply: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(APPROVAL_REPLY.none) }),
    Schema.Struct({
      kind: Schema.Literal(APPROVAL_REPLY.deny),
      askedAt: Schema.NonEmptyString,
      runId: chatIdentifier,
      toolId: chatIdentifier
    })
  ]),
  approvalMode: RequestedApprovalModeSchema,
  sentFrom: SentFromSchema,
  capture: ChatCaptureSchema,
  outputSchema: AnswerShapeSchema
}).check(
  Schema.makeFilter((request) =>
    request.message.trim().length > 0 || request.images.length > 0
      ? undefined
      : { path: ["message"], issue: "message or images must contain content" }
  )
)
export type ChatMessageInput = typeof ChatMessageInputSchema.Type

export interface PreparedChatMessage {
  readonly body: string
  readonly clientId: string
}

export const ToolResultInputSchema = Schema.Struct({
  runId: chatIdentifier,
  toolId: chatIdentifier,
  result: chatResult,
  decision: ToolDecisionSchema,
  asked: DecisionAskedSchema,
  command: RelayCommandSchema
})
export type ToolResultInput = typeof ToolResultInputSchema.Type

export const ConnectionResultInputSchema = Schema.Struct({
  runId: chatIdentifier,
  toolId: chatIdentifier,
  connectionId: chatIdentifier,
  result: ConnectionResultTextSchema,
  approved: Schema.Boolean
})
export type ConnectionResultInput = typeof ConnectionResultInputSchema.Type

export const CancelInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CANCEL_TARGET.run), runId: chatIdentifier }),
  Schema.Struct({
    kind: Schema.Literal(CANCEL_TARGET.session),
    sessionId: chatIdentifier,
    holdQueue: Schema.Boolean
  })
])
export type CancelInput = typeof CancelInputSchema.Type

const pageLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))

const turnWorkWindowSchemas = [
  Schema.Struct({ kind: Schema.Literal(HISTORY_WINDOW.latest) }),
  Schema.Struct({ kind: Schema.Literal(HISTORY_WINDOW.before), cursor: chatIdentifier }),
  Schema.Struct({ kind: Schema.Literal(HISTORY_WINDOW.after), cursor: chatIdentifier })
] as const

const TurnWorkWindowSchema = Schema.Union(turnWorkWindowSchemas)
const HistoryWindowSchema = Schema.Union([
  ...turnWorkWindowSchemas,
  Schema.Struct({ kind: Schema.Literal(HISTORY_WINDOW.around), cursor: chatIdentifier }),
  Schema.Struct({ kind: Schema.Literal(HISTORY_WINDOW.aroundSeq), seq: NonNegativeIntSchema })
])

export type TurnWorkWindow = typeof TurnWorkWindowSchema.Type
export type HistoryWindow = typeof HistoryWindowSchema.Type

type TurnWorkWindowQuery =
  | { readonly window: typeof HISTORY_WINDOW.latest }
  | {
      readonly window: typeof HISTORY_WINDOW.before | typeof HISTORY_WINDOW.after
      readonly cursor: string
    }

type HistoryWindowQuery =
  | TurnWorkWindowQuery
  | { readonly window: typeof HISTORY_WINDOW.around; readonly cursor: string }
  | { readonly window: typeof HISTORY_WINDOW.aroundSeq; readonly seq: number }

export const turnWorkWindow = (query: TurnWorkWindowQuery): TurnWorkWindow =>
  query.window === HISTORY_WINDOW.latest
    ? { kind: HISTORY_WINDOW.latest }
    : { kind: query.window, cursor: query.cursor }

export const historyWindow = (query: HistoryWindowQuery): HistoryWindow => {
  switch (query.window) {
    case HISTORY_WINDOW.around:
      return { kind: HISTORY_WINDOW.around, cursor: query.cursor }
    case HISTORY_WINDOW.aroundSeq:
      return { kind: HISTORY_WINDOW.aroundSeq, seq: query.seq }
    case HISTORY_WINDOW.latest:
    case HISTORY_WINDOW.before:
    case HISTORY_WINDOW.after:
      return turnWorkWindow(query)
  }
}

export const HistoryRouteOptionsSchema = Schema.Struct({
  sessionId: chatIdentifier,
  limit: pageLimit,
  window: HistoryWindowSchema
})
export type HistoryRouteOptions = typeof HistoryRouteOptionsSchema.Type

export const TurnWorkRouteOptionsSchema = Schema.Struct({
  sessionId: chatIdentifier,
  turnId: chatIdentifier,
  limit: pageLimit,
  window: TurnWorkWindowSchema,
  view: TurnWorkViewSchema
})
export type TurnWorkRouteOptions = typeof TurnWorkRouteOptionsSchema.Type

export const TurnDetailsRouteOptionsSchema = Schema.Struct({
  sessionId: chatIdentifier,
  turnId: chatIdentifier
})
export type TurnDetailsRouteOptions = typeof TurnDetailsRouteOptionsSchema.Type

export const ToolCallRouteOptionsSchema = Schema.Struct({
  sessionId: chatIdentifier,
  turnId: chatIdentifier,
  toolCallId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))
})
export type ToolCallRouteOptions = typeof ToolCallRouteOptionsSchema.Type

export const ToolResultValueRouteOptionsSchema = Schema.Struct({
  sessionId: chatIdentifier,
  toolCallId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  path: Schema.String.check(Schema.isMaxLength(500))
})
export type ToolResultValueRouteOptions = typeof ToolResultValueRouteOptionsSchema.Type

export const SessionIdAddressSchema = Schema.Struct({ sessionId: chatIdentifier })

export const QueuedMessageAddressSchema = Schema.Struct({
  clientId: chatIdentifier,
  sessionId: chatIdentifier
})

export const ChatReceiptResponseSchema = withExtras({
  run: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RECEIPT_RUN.none) }),
    Schema.Struct({ kind: Schema.Literal(RECEIPT_RUN.run), run_id: Schema.NonEmptyString })
  ]),
  session_id: chatIdentifier,
  status: ChatReceiptStatusSchema,
  delivery: ChatDeliverySchema,
  client_id: chatIdentifier
}).check(
  Schema.makeFilter((receipt) =>
    (receipt.status === CHAT_RECEIPT_STATUS.busy) === (receipt.run.kind === RECEIPT_RUN.none)
      ? undefined
      : { path: ["run"], issue: "must be none exactly when status is busy" }
  )
)

export type ChatReceipt = typeof ChatReceiptResponseSchema.Type

export const ChatAcknowledgementSchema = withExtras({ status: Schema.Literal("ok") })
export type ChatAcknowledgement = typeof ChatAcknowledgementSchema.Type

export const ConnectionResumeResponseSchema = withExtras({
  resumed: Schema.Array(
    withExtras({
      run_id: Schema.String,
      tool_id: Schema.String,
      connection_id: Schema.String
    })
  )
})
export type ConnectionResumeResponse = typeof ConnectionResumeResponseSchema.Type

export const CancelResponseSchema = withExtras({
  status: Schema.Literal("cancelling"),
  run_id: chatIdentifier,
  cancel_requested: Schema.Boolean,
  found: Schema.Literal(true)
})

export type CancelResponse = typeof CancelResponseSchema.Type

export const QueuedCancelResponseSchema = withExtras({
  status: Schema.Literal("cancelled"),
  client_id: chatIdentifier
})
export type QueuedCancelResponse = typeof QueuedCancelResponseSchema.Type

const queuedMessageContent = Schema.makeFilter(
  (value: { readonly message: string; readonly images: ReadonlyArray<unknown> }) =>
    value.message.trim().length > 0 || value.images.length > 0
      ? undefined
      : { path: ["message"], issue: "message or images must contain content" }
)

export const EnqueueChatMessageRequestSchema = withExtras({
  client_id: chatIdentifier,
  message: chatMessage,
  images: Schema.Array(ChatImageSchema),
  sent_from: SentFromSchema
}).check(queuedMessageContent)

const QueueOrderSchema = Schema.Array(chatIdentifier).check(
  Schema.isMaxLength(CHAT_QUEUE_LIMIT),
  Schema.makeFilter((ids) =>
    new Set(ids).size === ids.length ? undefined : "contains duplicate client IDs"
  )
)

export const ReorderChatQueueRequestSchema = Schema.Struct({ client_ids: QueueOrderSchema })

export const ReorderChatQueueInputSchema = Schema.Struct({
  sessionId: chatIdentifier,
  clientIds: QueueOrderSchema
})

const QueuedFailureSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(QUEUED_FAILURE.none) }),
  Schema.Struct({ kind: Schema.Literal(QUEUED_FAILURE.failed), reason: Schema.NonEmptyString })
])

export const QueuedChatMessageSchema = withExtras({
  client_id: chatIdentifier,
  message: chatMessage,
  images: Schema.Array(ChatImageSchema),
  enqueued_at: IsoDateTimeStringSchema,
  sent_from: SentFromSchema,
  failure: QueuedFailureSchema
})
export type QueuedChatMessage = typeof QueuedChatMessageSchema.Type

export const QueuedChatMessagesSchema = withExtras({
  session_id: chatIdentifier,
  messages: Schema.Array(QueuedChatMessageSchema).check(
    Schema.makeFilter((messages) =>
      new Set(messages.map((message) => message.client_id)).size === messages.length
        ? undefined
        : "contains duplicate client IDs"
    )
  )
})
export type QueuedChatMessages = typeof QueuedChatMessagesSchema.Type

export const EnqueueChatMessageInputSchema = Schema.Struct({
  sessionId: chatIdentifier,
  clientId: chatIdentifier,
  message: chatMessage,
  images: Schema.Array(ImageInputSchema),
  sentFrom: SentFromSchema
}).check(queuedMessageContent)
export type EnqueueChatMessageInput = typeof EnqueueChatMessageInputSchema.Type

export const ReactionAddressSchema = Schema.Struct({
  sessionId: chatIdentifier,
  messageId: chatIdentifier
})
export type ReactionAddress = typeof ReactionAddressSchema.Type
