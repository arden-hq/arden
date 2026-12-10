import { Schema, SchemaTransformation } from "effect"
import { eventTypeLiterals, SERVER_EVENT_TYPE } from "../common/event-types.js"
import type { ChatEventFrame, Framed } from "../common/event-fields.js"
import { event, isChatEventFrame, withExtras, NonNegativeIntSchema } from "../common/schema.js"
import { HistoryPageSchema, TurnShellSchema } from "./history-page-schema.js"
import { ContextBudgetSnapshotSchema, HistoryMessageSchema } from "./history-message-schema.js"
import { SessionRuntimeSnapshotSchema } from "./runtime-schema.js"
import { CanonicalTranscriptSchema, CanonicalTurnWorkSchema } from "./transcript-row.js"
import {
  runLifecycleEventSchemas,
  textStreamEventSchemas,
  reasoningStreamEventSchemas,
  toolCallEventSchemas,
  approvalEventSchemas,
  sessionStateEventSchemas
} from "./events/families.js"

export * from "./events/run.js"
export * from "./events/text.js"
export * from "./events/reasoning.js"
export * from "./events/tool.js"
export * from "./events/approval.js"
export * from "./events/session.js"
export * from "./interaction.js"
export * from "./runtime-schema.js"
export * from "./history-query-schema.js"
export * from "./history-page-schema.js"
export * from "./history-tool-call.js"
export * from "./history-message-schema.js"
export * from "./request-schema.js"
export * from "./transcript-row.js"
export { QuestionAnswerSchema, chatIdentifier as ChatIdentifierSchema } from "./schema-fields.js"

export const CHAT_RECEIPT_STATUS = {
  running: "running",
  queued: "queued",
  ingested: "ingested",
  accepted: "accepted",
  cancelled: "cancelled",
  busy: "busy",
  steered: "steered",
  active: "active",
  resumed: "resumed",
  completed: "completed",
  error: "error",
  failed: "failed",
  interrupted: "interrupted"
} as const

export const CHAT_DELIVERY = { started: "started", steered: "steered", none: "none" } as const
export const ACTIVE_WORK = { idle: "idle", running: "running" } as const
export const TOOL_CALL_RETURN = { pending: "pending", returned: "returned" } as const
export const TOOL_RESULT_VALUE = { value: "value", unavailable: "unavailable" } as const
export const TOOL_RESULT_VALUE_GAP = {
  noCall: "no_call",
  notJson: "not_json",
  noPath: "no_path",
  tooLarge: "too_large"
} as const

export const StreamKeepaliveEventSchema = event("stream_keepalive", {
  session_id: Schema.NonEmptyString,
  seq: NonNegativeIntSchema,
  latest_seq: NonNegativeIntSchema
}).check(
  Schema.makeFilter((event) =>
    event.seq === event.latest_seq
      ? undefined
      : { path: ["latest_seq"], issue: "must equal the SSE sequence" }
  )
)

const chatProjectionEventSchemas = [
  ...runLifecycleEventSchemas,
  ...textStreamEventSchemas,
  ...reasoningStreamEventSchemas,
  ...toolCallEventSchemas,
  ...approvalEventSchemas,
  ...sessionStateEventSchemas
] as const

export const ChatProjectionEventSchema = Schema.Union(chatProjectionEventSchemas)
export type ChatProjectionEvent = typeof ChatProjectionEventSchema.Type
export type FramedChatProjectionEvent = Framed<ChatProjectionEvent, ChatEventFrame>
export type SnapshotProjectionEvent = Framed<
  ChatProjectionEvent,
  ChatEventFrame & { readonly replay: true }
>

export const FramedChatProjectionEventSchema = ChatProjectionEventSchema.pipe(
  Schema.refine((event): event is FramedChatProjectionEvent => isChatEventFrame(event), {
    message: "chat events must carry session_id, seq, timestamp and replay"
  })
)

export const CHAT_PROJECTION_EVENT_TYPES: ReadonlySet<string> = eventTypeLiterals(
  chatProjectionEventSchemas
)

export const EPHEMERAL_CHAT_EVENT_TYPES = [
  SERVER_EVENT_TYPE.textMessageContent,
  SERVER_EVENT_TYPE.reasoningMessageContent,
  SERVER_EVENT_TYPE.toolCallArgs,
  SERVER_EVENT_TYPE.toolCallOutputDelta,
  SERVER_EVENT_TYPE.toolCallProgress,
  SERVER_EVENT_TYPE.runActivity,
  SERVER_EVENT_TYPE.inputTaken,
  SERVER_EVENT_TYPE.streamRetry,
  SERVER_EVENT_TYPE.tokenUsage
] as const satisfies ReadonlyArray<ChatProjectionEvent["type"]>

export type EphemeralChatEventType = (typeof EPHEMERAL_CHAT_EVENT_TYPES)[number]

const ephemeralChatEventTypes: ReadonlySet<string> = new Set(EPHEMERAL_CHAT_EVENT_TYPES)

export const isEphemeralChatEvent = <Event extends { readonly type: string }>(
  event: Event
): event is Extract<Event, { readonly type: EphemeralChatEventType }> =>
  ephemeralChatEventTypes.has(event.type)

const isKnownProjectionEventCandidate = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string" &&
  CHAT_PROJECTION_EVENT_TYPES.has(value.type)

export const ChatReceiptStatusSchema = Schema.Literals(Object.values(CHAT_RECEIPT_STATUS))
export type ChatReceiptStatus = typeof ChatReceiptStatusSchema.Type
export const ChatDeliverySchema = Schema.Literals(Object.values(CHAT_DELIVERY))
export type ChatDelivery = typeof ChatDeliverySchema.Type

export const chatDelivery = (status: ChatReceiptStatus): ChatDelivery => {
  if (status === CHAT_RECEIPT_STATUS.running) return CHAT_DELIVERY.started
  if (status === CHAT_RECEIPT_STATUS.queued) return CHAT_DELIVERY.steered
  return CHAT_DELIVERY.none
}

export const TurnDetailsQuerySchema = withExtras({
  session_id: Schema.NonEmptyString,
  turn_id: Schema.NonEmptyString
})

export const ToolCallQuerySchema = withExtras({
  session_id: Schema.NonEmptyString,
  turn_id: Schema.NonEmptyString,
  tool_call_id: Schema.NonEmptyString
})

export type ToolCallReturn = typeof ToolCallReturnSchema.Type

const ToolCallReturnSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TOOL_CALL_RETURN.pending) }),
  Schema.Struct({ kind: Schema.Literal(TOOL_CALL_RETURN.returned), text: Schema.String })
])

export const ToolCallResponseSchema = withExtras({
  tool_call_id: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
  result: ToolCallReturnSchema,
  is_error: Schema.Boolean
})
export type ToolCallResponse = typeof ToolCallResponseSchema.Type

export const callResult = (text: string | undefined): ToolCallReturn =>
  text === undefined
    ? { kind: TOOL_CALL_RETURN.pending }
    : { kind: TOOL_CALL_RETURN.returned, text }

export const ToolResultValueQuerySchema = Schema.Struct({
  path: Schema.String
})

export const ToolResultValueGapSchema = Schema.Literals(Object.values(TOOL_RESULT_VALUE_GAP))
export type ToolResultValueGap = typeof ToolResultValueGapSchema.Type

export const ToolResultValueResponseSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal(TOOL_RESULT_VALUE.value), value: Schema.Json }),
  Schema.Struct({
    status: Schema.Literal(TOOL_RESULT_VALUE.unavailable),
    reason: ToolResultValueGapSchema
  })
])
export type ToolResultValueResponse = typeof ToolResultValueResponseSchema.Type

export const ReadResponseSchema = withExtras({
  session_id: Schema.String,
  has_unread: Schema.Boolean
})
export type ReadResponse = typeof ReadResponseSchema.Type

export const TurnWorkResponseSchema = withExtras({
  turn_id: Schema.NonEmptyString,
  messages: Schema.Array(HistoryMessageSchema),
  page: HistoryPageSchema,
  transcript: CanonicalTurnWorkSchema
})
export type TurnWorkResponse = typeof TurnWorkResponseSchema.Type

export const TurnDetailsResponseSchema = withExtras({
  turn_id: Schema.String,
  messages: Schema.Array(HistoryMessageSchema),
  complete: Schema.Boolean
})
export type TurnDetailsResponse = typeof TurnDetailsResponseSchema.Type

const ActiveWorkTailSchema = withExtras({
  turn_id: Schema.NonEmptyString,
  page: HistoryPageSchema,
  transcript: CanonicalTurnWorkSchema
})

const ActiveWorkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(ACTIVE_WORK.idle) }),
  Schema.Struct({ kind: Schema.Literal(ACTIVE_WORK.running), work: ActiveWorkTailSchema })
])
export type ActiveWork = typeof ActiveWorkSchema.Type

export const HistoryResponseSchema = withExtras({
  active_work_tail: ActiveWorkSchema,
  runtime: SessionRuntimeSnapshotSchema,
  page: HistoryPageSchema,
  context_budget: ContextBudgetSnapshotSchema,
  turn_shells: Schema.Array(TurnShellSchema),
  transcript: CanonicalTranscriptSchema
})
export type HistoryResponse = typeof HistoryResponseSchema.Type

export const SnapshotProjectionEventSchema = ChatProjectionEventSchema.pipe(
  Schema.refine(
    (event): event is SnapshotProjectionEvent => isChatEventFrame(event) && event.replay === true,
    { message: "snapshot events must carry session_id, seq, timestamp and replay" }
  )
)

const knownSnapshotProjectionEventsSchema = Schema.Array(Schema.Unknown).pipe(
  Schema.decodeTo(
    Schema.Array(Schema.Unknown.pipe(Schema.decodeTo(SnapshotProjectionEventSchema))),
    SchemaTransformation.transform<ReadonlyArray<unknown>, ReadonlyArray<unknown>>({
      decode: (items) => items.filter(isKnownProjectionEventCandidate),
      encode: (items) => items
    })
  )
)

export const SessionResumeSnapshotSchema = withExtras({
  version: Schema.Literal(1),
  applied_seq: NonNegativeIntSchema,
  history: HistoryResponseSchema,
  active_events: knownSnapshotProjectionEventsSchema
}).check(
  Schema.makeFilter((snapshot) => {
    const issues: Array<Schema.FilterIssue> = []
    const runtime = snapshot.history.runtime
    if (
      runtime.latest_event_seq !== snapshot.applied_seq ||
      runtime.checkpoint_seq < 0 ||
      runtime.checkpoint_seq > snapshot.applied_seq
    ) {
      issues.push({
        path: ["history", "runtime"],
        issue: "history cursor must cover the snapshot exactly"
      })
    }
    let previousSequence = runtime.checkpoint_seq
    for (const [index, event] of snapshot.active_events.entries()) {
      if (
        event.session_id !== runtime.session_id ||
        !Number.isSafeInteger(event.seq) ||
        event.seq <= previousSequence ||
        event.seq > snapshot.applied_seq
      ) {
        issues.push({
          path: ["active_events", index],
          issue: "snapshot events must be ordered, replay-marked, and covered by applied_seq"
        })
      }
      previousSequence = event.seq
    }
    return issues
  })
)

export const StreamSnapshotEventSchema = withExtras({
  type: Schema.Literal("stream_snapshot"),
  session_id: Schema.NonEmptyString,
  seq: NonNegativeIntSchema,
  snapshot: SessionResumeSnapshotSchema
}).check(
  Schema.makeFilter((event) =>
    event.seq === event.snapshot.applied_seq &&
    event.session_id === event.snapshot.history.runtime.session_id
      ? undefined
      : "snapshot identity and applied sequence must match the frame"
  )
)

export const StreamLiveEventSchema = withExtras({
  type: Schema.Literal("stream_live"),
  session_id: Schema.NonEmptyString,
  seq: NonNegativeIntSchema,
  caught_up_through: NonNegativeIntSchema
}).check(
  Schema.makeFilter((event) =>
    event.seq === event.caught_up_through
      ? undefined
      : { path: ["caught_up_through"], issue: "must equal the SSE sequence" }
  )
)

export const StreamOverflowEventSchema = withExtras({
  type: Schema.Literal("stream_overflow"),
  session_id: Schema.NonEmptyString,
  seq: NonNegativeIntSchema,
  cursor: NonNegativeIntSchema,
  reason: Schema.Literals(["follower_buffer", "active_projection"] as const)
}).check(
  Schema.makeFilter((event) =>
    event.seq === event.cursor
      ? undefined
      : { path: ["cursor"], issue: "must equal the SSE sequence" }
  )
)

const chatServerEventSchemas = [
  FramedChatProjectionEventSchema,
  StreamKeepaliveEventSchema,
  StreamSnapshotEventSchema,
  StreamLiveEventSchema,
  StreamOverflowEventSchema
] as const

export const ChatServerEventSchema = Schema.Union(chatServerEventSchemas)
export type StreamSnapshotEvent = typeof StreamSnapshotEventSchema.Type
export type StreamLiveEvent = typeof StreamLiveEventSchema.Type
export type StreamOverflowEvent = typeof StreamOverflowEventSchema.Type
export type ChatServerEvent = typeof ChatServerEventSchema.Type
