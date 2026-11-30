import { sendMessage } from "@/actions/send-message";
import { steerMessage, type EnqueueMessageOptions } from "@/actions/steering";
import { appendError } from "@/actions/_shared";
import { QUEUE_CAP } from "@/stores/queue-cap";
import {
  persistQueuedMove,
  queueRestoreVerdict,
  runQueueWrite,
  waitForQueueWrites
} from "@/actions/queue";
import { cancelQueuedMessageApi, enqueueMessageApi } from "@/api/chat";
import { isApiRejection } from "@/api/core";
import { getState, type QueuedMessage } from "@/stores";
import { QUEUED_STATUS } from "@/stores/queue-types";
import { userErrorText } from "@/lib/format/userErrorText";
import { showNotice } from "@/lib/toast/toast";

export async function enqueueMessage(
  text: string,
  options: EnqueueMessageOptions = {}
): Promise<void> {
  const s = getState();
  const sessionId = s.currentSessionId;
  const trimmed = text.trim();
  const images = options.images ?? [];
  if (sessionId === null) return;
  if ((!trimmed && images.length === 0) || s.queuedMessages.length >= QUEUE_CAP) return;
  const clientId = crypto.randomUUID();
  s.addQueuedMessage({
    clientId,
    text: trimmed,
    images: [...images],
    sentFrom: options.sentFrom ?? null,
    status: "pending",
    enqueuedAt: Date.now()
  });
  try {
    await runQueueWrite(sessionId, () =>
      enqueueMessageApi({
        sessionId,
        clientId,
        message: trimmed,
        ...(options.sentFrom === undefined ? {} : { sentFrom: options.sentFrom }),
        ...(images.length === 0 ? {} : { images })
      })
    );
  } catch (error) {
    if (!isApiRejection(error)) return;
    getState().removeQueuedMessage(clientId);
    if (getState().currentSessionId !== sessionId) return;
    appendError(userErrorText(error));
  }
}

export function cancelQueuedMessage(clientId: string): void {
  const sessionId = getState().currentSessionId;
  getState().removeQueuedMessage(clientId);
  if (sessionId === null) return;
  getState().removePendingSteer({ sessionId, clientId });
  void runQueueWrite(sessionId, () => cancelQueuedMessageApi(sessionId, clientId)).catch(
    () => undefined
  );
}

export function cancelQueuedMessageUndoable(clientId: string, notice: { title: string }): void {
  const state = getState();
  const sessionId = state.currentSessionId;
  const index = state.queuedMessages.findIndex((item) => item.clientId === clientId);
  const message = state.queuedMessages[index];
  cancelQueuedMessage(clientId);
  if (sessionId === null || message === undefined || message.status === QUEUED_STATUS.sending)
    return;
  showNotice({
    title: notice.title,
    action: {
      label: "Undo",
      onClick: () => {
        const latest = getState();
        const verdict = queueRestoreVerdict({
          sameSession: latest.currentSessionId === sessionId,
          alreadyQueued: latest.queuedMessages.some((item) => item.clientId === clientId),
          queueLength: latest.queuedMessages.length
        });
        if (verdict === "stale") return;
        if (verdict === "full") {
          showNotice({ title: "The queue is full, so it stays where it is" });
          return;
        }
        void restoreQueuedMessage(sessionId, message, index).then((restored) => {
          if (!restored) showNotice({ title: "Could not put it back in the queue" });
        });
      }
    }
  });
}

async function restoreQueuedMessage(
  sessionId: string,
  message: QueuedMessage,
  index: number
): Promise<boolean> {
  getState().addQueuedMessage({
    clientId: message.clientId,
    text: message.text,
    images: message.images,
    sentFrom: message.sentFrom,
    enqueuedAt: message.enqueuedAt,
    status: "pending"
  });
  if (!getState().queuedMessages.some((item) => item.clientId === message.clientId)) return false;
  try {
    await runQueueWrite(sessionId, () =>
      enqueueMessageApi({
        sessionId,
        clientId: message.clientId,
        message: message.text,
        ...(message.sentFrom === null ? {} : { sentFrom: message.sentFrom }),
        ...(message.images.length === 0 ? {} : { images: message.images })
      })
    );
  } catch (error) {
    if (!isApiRejection(error)) return true;
    getState().removeQueuedMessage(message.clientId);
    return false;
  }
  moveQueuedMessage(message.clientId, index);
  return true;
}

export function moveQueuedMessage(clientId: string, toIndex: number): void {
  persistQueuedMove(clientId, toIndex);
}

export async function sendQueuedMessageNow(clientId: string): Promise<void> {
  const currentSessionId = getState().currentSessionId;
  if (currentSessionId === null || !(await waitForQueueWrites(currentSessionId))) return;
  const state = getState();
  if (state.currentSessionId !== currentSessionId) return;
  const sessionId = state.currentSessionId;
  const message = state.queuedMessages.find((item) => item.clientId === clientId);
  if (!message || !sessionId || message.status === QUEUED_STATUS.sending) return;
  state.setQueuedMessageStatus(clientId, "sending");
  const send = state.running ? steerMessage : sendMessage;
  const accepted = await send(message.text, {
    clientId,
    fromQueue: true,
    sentFrom: message.sentFrom ?? undefined,
    images: message.images
  });
  const latest = getState();
  if (latest.currentSessionId !== sessionId) return;
  if (accepted) latest.removeQueuedMessage(clientId);
  else latest.setQueuedMessageStatus(clientId, "failed");
}
