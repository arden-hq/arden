import {
  chatDecoders,
  chatRequests,
  chatRoutes,
  type ChatMessageInput,
  type ChatReceipt,
  type ChatReceiptStatus,
  type ConnectionResultInput,
  type EnqueueChatMessageInput,
  type HistoryMessage,
  type HistoryPage,
  type HistoryResponse,
  type HistoryRouteOptions,
  type QueuedChatMessages,
  type ToolCallResponse,
  type ToolCallRouteOptions,
  type RunsStatus,
  type TurnWorkResponse,
  type TurnWorkRouteOptions,
  type ToolResultValueResponse,
  type ToolResultValueRouteOptions
} from "@arden-hq/protocol/chat";
import {
  todoDecoders,
  todoRoutes,
  type EffectiveSessionTodo
} from "@arden-hq/protocol/sessions/todos";
import type { JsonValue } from "@arden-hq/protocol";
import { apiDecoded } from "@/api/core";

export type { HistoryMessage, HistoryPage, HistoryResponse, TurnWorkResponse };

type ConnectionResume = ReturnType<typeof chatDecoders.connectionResume>;

export const RECEIPT_STATUS = { queued: "queued" } as const satisfies Record<
  string,
  ChatReceiptStatus
>;
export const RUN_NOT_FOUND = "Run not found";

export async function sendChatMessageApi(input: ChatMessageInput): Promise<ChatReceipt> {
  const prepared = chatRequests.message(input);
  return apiDecoded(chatRoutes.message, chatDecoders.receipt, {
    method: "POST",
    body: prepared.body
  });
}

export function listQueuedMessagesApi(sessionId: string): Promise<QueuedChatMessages> {
  return apiDecoded(chatRoutes.queue(sessionId), chatDecoders.queue);
}

export async function enqueueMessageApi(input: EnqueueChatMessageInput): Promise<void> {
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

export async function submitConnectionResultApi(input: ConnectionResultInput): Promise<void> {
  await apiDecoded(chatRoutes.connectionResult, chatDecoders.acknowledgement, {
    method: "POST",
    body: chatRequests.connectionResult(input)
  });
}

export function resumeConnectionsApi(): Promise<ConnectionResume> {
  return apiDecoded(chatRoutes.connectionResume, chatDecoders.connectionResume, {
    method: "POST"
  });
}

export function getChatHistoryApi(options: HistoryRouteOptions): Promise<HistoryResponse> {
  return apiDecoded(chatRoutes.history(options), chatDecoders.history);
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

export async function submitToolResult(payload: {
  run_id: string;
  tool_id: string;
  result: string;
  approved: boolean;
  grant_standing?: boolean;
  grant_list?: "space" | "global";
  attach_folder_to_space?: boolean;
  edited_arguments?: Readonly<Record<string, JsonValue>>;
  alternative?: "draft";
}): Promise<void> {
  await apiDecoded(chatRoutes.toolResult, chatDecoders.acknowledgement, {
    method: "POST",
    body: chatRequests.toolResult({
      runId: payload.run_id,
      toolId: payload.tool_id,
      result: payload.result,
      approved: payload.approved,
      ...(payload.grant_standing === undefined ? {} : { grantStanding: payload.grant_standing }),
      ...(payload.grant_list === undefined ? {} : { grantList: payload.grant_list }),
      ...(payload.attach_folder_to_space === undefined
        ? {}
        : { attachFolderToSpace: payload.attach_folder_to_space }),
      ...(payload.edited_arguments === undefined
        ? {}
        : { editedArguments: payload.edited_arguments }),
      ...(payload.alternative === undefined ? {} : { alternative: payload.alternative })
    })
  });
}

export async function cancelRun(
  runId: string | null,
  sessionId?: string | null,
  options: { readonly holdQueue?: boolean } = {}
): Promise<void> {
  const send = async (input: Parameters<typeof chatRequests.cancel>[0]): Promise<void> => {
    await apiDecoded(chatRoutes.cancel, chatDecoders.cancel, {
      method: "POST",
      body: chatRequests.cancel(input)
    });
  };
  if (runId && options.holdQueue !== true) return send({ runId });
  if (sessionId === null || sessionId === undefined) {
    throw new Error("Cancel needs a run or a session");
  }
  return send({ sessionId, ...(options.holdQueue === true ? { holdQueue: true } : {}) });
}

export async function getSessionTodoApi(sessionId: string): Promise<EffectiveSessionTodo | null> {
  return apiDecoded(todoRoutes.item(sessionId), todoDecoders.response);
}
