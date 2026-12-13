import {
  chatDecoders,
  chatRequests,
  chatRoutes,
  ANSWER_SHAPE,
  APPROVAL_REPLY,
  CANCEL_TARGET,
  CHAT_CAPTURE,
  HISTORY_WINDOW,
  RECEIPT_RUN,
  REQUESTED_MODE,
  SENT_FROM,
  PAGE_BOUNDS,
  type CancelInput,
  type ChatApprovalMode,
  type ChatCaptureVia,
  type ChatImageInput,
  type ChatReplyContext,
  type ChatSentFrom,
  type ConnectionResumeResponse,
  type SentFrom,
  type ChatMessageInput,
  type ChatReceipt,
  type ConnectionResultInput,
  type EnqueueChatMessageInput,
  type HistoryMessage,
  type HistoryPage,
  type HistoryResponse,
  type HistoryWindow,
  type MessageReactionsResponse,
  type QueuedChatMessages,
  type ToolCallResponse,
  type ToolCallRouteOptions,
  type ToolResultInput,
  type RunsStatus,
  type TurnWorkResponse,
  type TurnWorkRouteOptions,
  type ToolResultValueResponse,
  type ToolResultValueRouteOptions
} from "@arden-hq/protocol/chat";
import {
  todoDecoders,
  todoRoutes,
  type EffectiveSessionTodoResponse
} from "@arden-hq/protocol/sessions/todos";
import { apiDecoded } from "@/api/core";

export type { HistoryMessage, HistoryPage, HistoryResponse, TurnWorkResponse };

export const RUN_NOT_FOUND = "Run not found";

export function pageBefore(page: HistoryPage | undefined): string | null {
  return page?.bounds.kind === PAGE_BOUNDS.bounded ? page.bounds.before : null;
}

export function pageAfter(page: HistoryPage | undefined): string | null {
  return page?.bounds.kind === PAGE_BOUNDS.bounded ? page.bounds.after : null;
}

export interface ChatSend {
  readonly sessionId: string;
  readonly clientId: string;
  readonly message: string;
  readonly images?: ReadonlyArray<ChatImageInput> | undefined;
  readonly replyTo?: ReadonlyArray<ChatReplyContext> | undefined;
  readonly approvalReply?:
    | { readonly runId: string; readonly toolId: string; readonly askedAt: string }
    | undefined;
  readonly approvalMode?: ChatApprovalMode | undefined;
  readonly sentFrom?: ChatSentFrom | undefined;
  readonly capture?: ChatCaptureVia | undefined;
}

const surfaceOf = (sentFrom: ChatSentFrom | undefined): SentFrom =>
  sentFrom === undefined
    ? { kind: SENT_FROM.typed }
    : { kind: SENT_FROM.surface, surface: sentFrom };

function chatMessageInput(send: ChatSend): ChatMessageInput {
  return {
    sessionId: send.sessionId,
    clientId: send.clientId,
    message: send.message,
    images: send.images ?? [],
    replyTo: send.replyTo ?? [],
    approvalReply:
      send.approvalReply === undefined
        ? { kind: APPROVAL_REPLY.none }
        : {
            kind: APPROVAL_REPLY.deny,
            runId: send.approvalReply.runId,
            toolId: send.approvalReply.toolId,
            askedAt: send.approvalReply.askedAt
          },
    approvalMode:
      send.approvalMode === undefined
        ? { kind: REQUESTED_MODE.current }
        : { kind: REQUESTED_MODE.mode, mode: send.approvalMode },
    sentFrom: surfaceOf(send.sentFrom),
    capture:
      send.capture === undefined
        ? { kind: CHAT_CAPTURE.none }
        : { kind: CHAT_CAPTURE.capture, via: send.capture },
    outputSchema: { kind: ANSWER_SHAPE.free }
  };
}

export function receiptRunId(receipt: ChatReceipt): string | null {
  return receipt.run.kind === RECEIPT_RUN.run ? receipt.run.run_id : null;
}

export async function sendChatMessageApi(send: ChatSend): Promise<ChatReceipt> {
  const prepared = chatRequests.message(chatMessageInput(send));
  return apiDecoded(chatRoutes.message, chatDecoders.receipt, {
    method: "POST",
    body: prepared.body
  });
}

export function listQueuedMessagesApi(sessionId: string): Promise<QueuedChatMessages> {
  return apiDecoded(chatRoutes.queue(sessionId), chatDecoders.queue);
}

export async function enqueueMessageApi(
  send: Pick<ChatSend, "sessionId" | "clientId" | "message" | "images" | "sentFrom">
): Promise<void> {
  const input: EnqueueChatMessageInput = {
    sessionId: send.sessionId,
    clientId: send.clientId,
    message: send.message,
    images: send.images ?? [],
    sentFrom: surfaceOf(send.sentFrom)
  };
  await apiDecoded(chatRoutes.queue(input.sessionId), chatDecoders.queuedMessage, {
    method: "POST",
    body: chatRequests.enqueue(input)
  });
}

export function reorderQueuedMessagesApi(
  sessionId: string,
  clientIds: readonly string[]
): Promise<QueuedChatMessages> {
  return apiDecoded(chatRoutes.queue(sessionId), chatDecoders.queue, {
    method: "PUT",
    body: chatRequests.reorderQueue({ sessionId, clientIds })
  });
}

export async function cancelQueuedMessageApi(sessionId: string, clientId: string): Promise<void> {
  await apiDecoded(
    chatRoutes.queuedMessage({ sessionId, clientId }),
    chatDecoders.queuedCancellation,
    { method: "DELETE" }
  );
}

export function setMessageReaction(
  sessionId: string,
  messageId: string,
  emoji: string
): Promise<MessageReactionsResponse> {
  return apiDecoded(chatRoutes.reaction({ sessionId, messageId }), chatDecoders.reactions, {
    method: "PUT",
    body: chatRequests.reaction({ emoji })
  });
}

export function clearMessageReaction(
  sessionId: string,
  messageId: string
): Promise<MessageReactionsResponse> {
  return apiDecoded(chatRoutes.reaction({ sessionId, messageId }), chatDecoders.reactions, {
    method: "DELETE"
  });
}

export async function submitConnectionResultApi(input: ConnectionResultInput): Promise<void> {
  await apiDecoded(chatRoutes.connectionResult, chatDecoders.acknowledgement, {
    method: "POST",
    body: chatRequests.connectionResult(input)
  });
}

export function resumeConnectionsApi(): Promise<ConnectionResumeResponse> {
  return apiDecoded(chatRoutes.connectionResume, chatDecoders.connectionResume, {
    method: "POST"
  });
}

export interface HistoryQuery {
  readonly sessionId: string;
  readonly limit: number;
  readonly window?: HistoryWindow;
}

export function getChatHistoryApi(query: HistoryQuery): Promise<HistoryResponse> {
  return apiDecoded(
    chatRoutes.history({
      sessionId: query.sessionId,
      limit: query.limit,
      window: query.window ?? { kind: HISTORY_WINDOW.latest }
    }),
    chatDecoders.history
  );
}

export function getTurnWorkApi(options: TurnWorkRouteOptions): Promise<TurnWorkResponse> {
  return apiDecoded(chatRoutes.turnWork(options), chatDecoders.turnWork);
}

export function getToolCallApi(
  options: ToolCallRouteOptions,
  init: { readonly signal?: AbortSignal } = {}
): Promise<ToolCallResponse> {
  return apiDecoded(chatRoutes.toolCall(options), chatDecoders.toolCall, init);
}

export function getToolResultValueApi(
  options: ToolResultValueRouteOptions
): Promise<ToolResultValueResponse> {
  return apiDecoded(chatRoutes.toolResultValue(options), chatDecoders.toolResultValue);
}

export function getActiveRunsApi(): Promise<RunsStatus> {
  return apiDecoded(chatRoutes.runsStatus, chatDecoders.runsStatus);
}

export async function submitToolResult(input: ToolResultInput): Promise<void> {
  await apiDecoded(chatRoutes.toolResult, chatDecoders.acknowledgement, {
    method: "POST",
    body: chatRequests.toolResult(input)
  });
}

export async function cancelRun(
  runId: string | null,
  sessionId?: string | null,
  options: { readonly holdQueue?: boolean } = {}
): Promise<void> {
  const send = async (input: CancelInput): Promise<void> => {
    await apiDecoded(chatRoutes.cancel, chatDecoders.cancel, {
      method: "POST",
      body: chatRequests.cancel(input)
    });
  };
  if (runId && options.holdQueue !== true) return send({ kind: CANCEL_TARGET.run, runId });
  if (sessionId === null || sessionId === undefined) {
    throw new Error("Cancel needs a run or a session");
  }
  return send({
    kind: CANCEL_TARGET.session,
    sessionId,
    holdQueue: options.holdQueue === true
  });
}

export function getSessionTodoApi(sessionId: string): Promise<EffectiveSessionTodoResponse> {
  return apiDecoded(todoRoutes.item(sessionId), todoDecoders.item);
}
