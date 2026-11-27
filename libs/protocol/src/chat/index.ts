import { decoderFor, projectedDecoderFor, routeFor, strict } from "../common/boundary.js"
import { decodeServerEventStream, decodeServerEventStreamBuffer } from "../transport/sse.js"
import { ServerEventSchema } from "../events/schema.js"
import { ChangeEvidenceSchema } from "./change-evidence.js"
import { PersistedChildAgentMetadataSchema } from "./child-agent.js"
import { CommunicationEnvelopeSchema } from "./communication-schema.js"
import { GmailSendReceiptSchema } from "./gmail-receipt.js"
import {
  HistoryResponseSchema,
  TurnWorkResponseSchema,
  TurnDetailsResponseSchema,
  ToolCallResponseSchema,
  ToolResultValueResponseSchema,
  MarkSessionReadResponseSchema
} from "./schema.js"
import {
  CancelInputSchema,
  CancelResponseSchema,
  ChatAcknowledgementSchema,
  ChatMessageInputSchema,
  ChatReceiptResponseSchema,
  ConnectionResultInputSchema,
  ConnectionResumeResponseSchema,
  EnqueueChatMessageInputSchema,
  HistoryRouteOptionsSchema,
  QueuedCancelResponseSchema,
  QueuedChatMessageSchema,
  QueuedChatMessagesSchema,
  QueuedMessageAddressSchema,
  ReorderChatQueueInputSchema,
  RunsStatusSchema,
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
import {
  mapCancelResponse,
  mapChatAcknowledgement,
  mapChatReceipt,
  mapQueuedCancelResponse,
  mapReadResponse,
  mapRunsStatus
} from "./facade-mappers.js"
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
export {
  historyWindow,
  turnWorkWindow,
  type ActiveRunSummary,
  type CancelResponse,
  type ChatAcknowledgement,
  type ChatReceipt,
  type QueuedCancelResponse,
  type ReadResponse,
  type ReceiptRun,
  type RunsStatus
} from "./facade-mappers.js"
export * from "./activity.js"
export * from "./answered-in-turn.js"
export * from "./preview-line.js"
export * from "./citation-markers.js"
export * from "./answer-blocks.js"
export * from "./attached-files.js"
export * from "./run-failure.js"
export * from "./restart-words.js"
export * from "./tool-display.js"
export * from "./capability-proposal.js"

const imageWire = (images: ReadonlyArray<ChatImageInput>) =>
  images.map((image) => ({ type: "image" as const, media_type: image.mediaType, data: image.data }))

const windowQuery = (query: URLSearchParams, window: HistoryWindow): void => {
  query.set("window", window.kind)
  if (window.kind === HISTORY_WINDOW.aroundSeq) query.set("seq", String(window.seq))
  else if (window.kind !== HISTORY_WINDOW.latest) query.set("cursor", window.cursor)
}

export const chatDecoders = {
  changeEvidence: decoderFor(ChangeEvidenceSchema, "Invalid change evidence", strict),
  receipt: projectedDecoderFor(ChatReceiptResponseSchema, mapChatReceipt, "Invalid chat receipt"),
  acknowledgement: projectedDecoderFor(
    ChatAcknowledgementSchema,
    mapChatAcknowledgement,
    "Invalid chat acknowledgement"
  ),
  connectionResume: decoderFor(
    ConnectionResumeResponseSchema,
    "Invalid connection-resume response"
  ),
  cancel: projectedDecoderFor(CancelResponseSchema, mapCancelResponse, "Invalid chat cancellation"),
  queuedCancellation: projectedDecoderFor(
    QueuedCancelResponseSchema,
    mapQueuedCancelResponse,
    "Invalid queued-message cancellation"
  ),
  queue: decoderFor(QueuedChatMessagesSchema, "Invalid queued-message list"),
  queuedMessage: decoderFor(QueuedChatMessageSchema, "Invalid queued message"),
  history: decoderFor(HistoryResponseSchema, "Invalid session history"),
  turnWork: decoderFor(TurnWorkResponseSchema, "Invalid turn work"),
  turnDetails: decoderFor(TurnDetailsResponseSchema, "Invalid turn details"),
  toolCall: decoderFor(ToolCallResponseSchema, "Invalid tool call", strict),
  toolResultValue: decoderFor(ToolResultValueResponseSchema, "Invalid tool-result value"),
  read: projectedDecoderFor(
    MarkSessionReadResponseSchema,
    mapReadResponse,
    "Invalid session-read response"
  ),
  runsStatus: projectedDecoderFor(RunsStatusSchema, mapRunsStatus, "Invalid active-run status"),
  event: decoderFor(ServerEventSchema, "Invalid server event"),
  eventStream: decodeServerEventStream,
  eventStreamBuffer: decodeServerEventStreamBuffer,
  childAgentMetadata: decoderFor(
    PersistedChildAgentMetadataSchema,
    "Invalid child-agent metadata",
    strict
  ),
  communication: decoderFor(CommunicationEnvelopeSchema, "Invalid communication envelope"),
  gmailSendReceipt: decoderFor(GmailSendReceiptSchema, "Invalid Gmail send receipt")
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
  )
} as const
