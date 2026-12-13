import { decoderFor, routeFor, strict } from "../common/boundary.js"
import { decodeServerEventStream, decodeServerEventStreamBuffer } from "../transport/sse.js"
import { ServerEventSchema } from "../events/schema.js"
import { ChangeEvidenceSchema } from "./change-evidence.js"
import { PersistedChildAgentMetadataSchema } from "./child-agent.js"
import { CommunicationEnvelopeSchema } from "./communication-schema.js"
import { GmailSendReceiptSchema } from "./gmail-receipt.js"
import { MessageReactionsResponseSchema, SetMessageReactionRequestSchema } from "./reactions.js"
import {
  HistoryResponseSchema,
  ReadResponseSchema,
  ToolCallResponseSchema,
  ToolResultValueResponseSchema,
  TurnWorkResponseSchema
} from "./schema.js"
import {
  CancelInputSchema,
  ChatAcknowledgementSchema,
  ConnectionResumeResponseSchema,
  RunsStatusSchema,
  CancelResponseSchema,
  ChatMessageInputSchema,
  ChatReceiptResponseSchema,
  ConnectionResultInputSchema,
  EnqueueChatMessageInputSchema,
  HistoryRouteOptionsSchema,
  QueuedCancelResponseSchema,
  QueuedChatMessageSchema,
  QueuedChatMessagesSchema,
  QueuedMessageAddressSchema,
  ReactionAddressSchema,
  ReorderChatQueueInputSchema,
  SessionIdAddressSchema,
  ToolCallRouteOptionsSchema,
  ToolResultInputSchema,
  ToolResultValueRouteOptionsSchema,
  TurnDetailsRouteOptionsSchema,
  TurnWorkRouteOptionsSchema,
  type ChatImageInput,
  type HistoryWindow,
  type PreparedChatMessage
} from "./facade-schema.js"
import { APPROVAL_REPLY, CANCEL_TARGET } from "./request-schema.js"
import { HISTORY_WINDOW } from "./history-query-schema.js"

export { INTERACTION_KIND } from "@arden-hq/std/message-vocabulary"
export {
  CHAT_MESSAGE_MAX_LENGTH,
  CHAT_QUEUE_LIMIT,
  CHAT_REPLY_QUOTES_MAX,
  HISTORY_PAGE_LIMIT
} from "./schema-fields.js"
export * from "./effect.js"
export * from "./runtime.js"
export * from "./activity.js"
export * from "./preview-line.js"
export * from "./citation-markers.js"
export * from "./answer-blocks.js"
export * from "./bubbles.js"
export * from "./attached-files.js"
export * from "./run-failure.js"
export * from "./restart-words.js"
export * from "./tool-display.js"
export * from "./capability-proposal.js"
export * from "./reactions.js"

const imageWire = (images: ReadonlyArray<ChatImageInput>) =>
  images.map((image) => ({ type: "image" as const, media_type: image.mediaType, data: image.data }))

const windowQuery = (query: URLSearchParams, window: HistoryWindow): void => {
  query.set("window", window.kind)
  if (window.kind === HISTORY_WINDOW.aroundSeq) query.set("seq", String(window.seq))
  else if (window.kind !== HISTORY_WINDOW.latest) query.set("cursor", window.cursor)
}

export const chatDecoders = {
  changeEvidence: decoderFor(ChangeEvidenceSchema, "Invalid change evidence", strict),
  receipt: decoderFor(ChatReceiptResponseSchema, "Invalid chat receipt"),
  cancel: decoderFor(CancelResponseSchema, "Invalid chat cancellation"),
  queuedCancellation: decoderFor(QueuedCancelResponseSchema, "Invalid queued-message cancellation"),
  queue: decoderFor(QueuedChatMessagesSchema, "Invalid queued-message list"),
  queuedMessage: decoderFor(QueuedChatMessageSchema, "Invalid queued message"),
  history: decoderFor(HistoryResponseSchema, "Invalid session history"),
  turnWork: decoderFor(TurnWorkResponseSchema, "Invalid turn work"),
  acknowledgement: decoderFor(ChatAcknowledgementSchema, "Invalid chat acknowledgement"),
  connectionResume: decoderFor(ConnectionResumeResponseSchema, "Invalid connection resume"),
  runsStatus: decoderFor(RunsStatusSchema, "Invalid runs status"),
  toolCall: decoderFor(ToolCallResponseSchema, "Invalid tool call"),
  toolResultValue: decoderFor(ToolResultValueResponseSchema, "Invalid tool result value"),
  read: decoderFor(ReadResponseSchema, "Invalid read receipt"),
  event: decoderFor(ServerEventSchema, "Invalid server event"),
  eventStream: decodeServerEventStream,
  eventStreamBuffer: decodeServerEventStreamBuffer,
  childAgentMetadata: decoderFor(
    PersistedChildAgentMetadataSchema,
    "Invalid child-agent metadata",
    strict
  ),
  communication: decoderFor(CommunicationEnvelopeSchema, "Invalid communication envelope"),
  gmailSendReceipt: decoderFor(GmailSendReceiptSchema, "Invalid Gmail send receipt"),
  reactions: decoderFor(MessageReactionsResponseSchema, "Invalid message reactions response")
} as const

export const chatRequests = {
  message: routeFor(
    ChatMessageInputSchema,
    (input): PreparedChatMessage => ({
      clientId: input.clientId,
      body: JSON.stringify({
        session_id: input.sessionId,
        client_id: input.clientId,
        message: input.message,
        images: imageWire(input.images),
        reply_to: input.replyTo.map((quoted) => ({
          message_id: quoted.messageId,
          role: quoted.role,
          content: quoted.content
        })),
        approval_reply:
          input.approvalReply.kind === APPROVAL_REPLY.deny
            ? {
                kind: APPROVAL_REPLY.deny,
                asked_at: input.approvalReply.askedAt,
                run_id: input.approvalReply.runId,
                tool_id: input.approvalReply.toolId
              }
            : input.approvalReply,
        approval_mode: input.approvalMode,
        sent_from: input.sentFrom,
        capture: input.capture,
        output_schema: input.outputSchema
      })
    }),
    "Invalid chat-message request"
  ),
  toolResult: routeFor(
    ToolResultInputSchema,
    (input) =>
      JSON.stringify({
        run_id: input.runId,
        tool_id: input.toolId,
        result: input.result,
        decision: input.decision,
        asked: input.asked,
        command: input.command
      }),
    "Invalid tool-result request"
  ),
  connectionResult: routeFor(
    ConnectionResultInputSchema,
    (input) =>
      JSON.stringify({
        run_id: input.runId,
        tool_id: input.toolId,
        connection_id: input.connectionId,
        result: input.result,
        approved: input.approved
      }),
    "Invalid connection-result request"
  ),
  cancel: routeFor(
    CancelInputSchema,
    (input) =>
      input.kind === CANCEL_TARGET.run
        ? JSON.stringify({ kind: input.kind, run_id: input.runId })
        : JSON.stringify({
            kind: input.kind,
            session_id: input.sessionId,
            hold_queue: input.holdQueue
          }),
    "Invalid chat cancellation request"
  ),
  reorderQueue: routeFor(
    ReorderChatQueueInputSchema,
    (input) => JSON.stringify({ client_ids: input.clientIds }),
    "Invalid queue order"
  ),
  enqueue: routeFor(
    EnqueueChatMessageInputSchema,
    (input) =>
      JSON.stringify({
        client_id: input.clientId,
        message: input.message,
        images: imageWire(input.images),
        sent_from: input.sentFrom
      }),
    "Invalid queued-message request"
  ),
  reaction: routeFor(
    SetMessageReactionRequestSchema,
    (input) => JSON.stringify({ emoji: input.emoji }),
    "Invalid message reaction request"
  )
} as const

const readRoute = routeFor(
  SessionIdAddressSchema,
  ({ sessionId }) => `/sessions/${encodeURIComponent(sessionId)}/read`,
  "Invalid session-read route"
)
const eventRoute = routeFor(
  SessionIdAddressSchema,
  ({ sessionId }) => `/chat/events/${encodeURIComponent(sessionId)}`,
  "Invalid chat event route"
)
const queueRoute = routeFor(
  SessionIdAddressSchema,
  ({ sessionId }) => `/sessions/${encodeURIComponent(sessionId)}/queue`,
  "Invalid Session queue route"
)

export const chatRoutes = {
  message: "/chat/message",
  toolResult: "/tools/result",
  connectionResult: "/connections/result",
  connectionResume: "/connections/resume",
  cancel: "/cancel",
  runsStatus: "/chat/runs/status",
  history: routeFor(
    HistoryRouteOptionsSchema,
    (options) => {
      const query = new URLSearchParams({
        session_id: options.sessionId,
        limit: String(options.limit)
      })
      windowQuery(query, options.window)
      return `/session/history?${query.toString()}`
    },
    "Invalid history route"
  ),
  turnWork: routeFor(
    TurnWorkRouteOptionsSchema,
    (options) => {
      const query = new URLSearchParams({
        session_id: options.sessionId,
        turn_id: options.turnId,
        limit: String(options.limit),
        view: options.view
      })
      windowQuery(query, options.window)
      return `/session/turn-work?${query.toString()}`
    },
    "Invalid turn-work route"
  ),
  turnDetails: routeFor(
    TurnDetailsRouteOptionsSchema,
    (options) =>
      `/session/turn-details?${new URLSearchParams({
        session_id: options.sessionId,
        turn_id: options.turnId
      }).toString()}`,
    "Invalid turn-details route"
  ),
  toolCall: routeFor(
    ToolCallRouteOptionsSchema,
    (options) =>
      `/session/tool-call?${new URLSearchParams({
        session_id: options.sessionId,
        turn_id: options.turnId,
        tool_call_id: options.toolCallId
      }).toString()}`,
    "Invalid tool-call route"
  ),
  toolResultValue: routeFor(
    ToolResultValueRouteOptionsSchema,
    (options) =>
      `/sessions/${encodeURIComponent(options.sessionId)}/tool-results/${encodeURIComponent(options.toolCallId)}?${new URLSearchParams({ path: options.path }).toString()}`,
    "Invalid tool-result route"
  ),
  markRead: readRoute,
  events: (sessionId: string): string => eventRoute({ sessionId }),
  queue: (sessionId: string): string => queueRoute({ sessionId }),
  queuedMessage: routeFor(
    QueuedMessageAddressSchema,
    ({ clientId, sessionId }) =>
      `/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(clientId)}`,
    "Invalid queued-message route"
  ),
  reaction: routeFor(
    ReactionAddressSchema,
    ({ messageId, sessionId }) =>
      `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/reaction`,
    "Invalid message reaction route"
  )
} as const
