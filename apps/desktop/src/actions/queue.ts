import { UI_ROLE } from "@/stores/types";
import { QUEUE_CAP } from "@/stores/queue-cap";
import { listQueuedMessagesApi, reorderQueuedMessagesApi } from "@/api/chat";
import { getState, setState } from "@/stores";
import { userErrorText } from "@/lib/format/userErrorText";

const queueWrites = new Map<string, Promise<unknown>>();
const plannedOrders = new Map<string, readonly string[]>();
const uncertainOrders = new Set<string>();

export function runQueueWrite<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
  queueReadGeneration++;
  const previous = queueWrites.get(sessionId) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(operation);
  queueWrites.set(sessionId, result);
  const settled = () => {
    if (queueWrites.get(sessionId) === result) queueWrites.delete(sessionId);
  };
  void result.then(settled, settled);
  return result;
}

export async function waitForQueueWrites(sessionId: string): Promise<boolean> {
  let pending;
  while ((pending = queueWrites.get(sessionId)) !== undefined) {
    await pending.catch(() => undefined);
  }
  return !uncertainOrders.has(sessionId);
}

function applyQueueOrder(sessionId: string, clientIds: readonly string[]): void {
  const state = getState();
  if (state.currentSessionId !== sessionId) return;
  const remaining = new Map(state.queuedMessages.map((message) => [message.clientId, message]));
  const ordered = clientIds.flatMap((id) => {
    const message = remaining.get(id);
    remaining.delete(id);
    return message === undefined ? [] : [message];
  });
  setState({ queuedMessages: [...ordered, ...remaining.values()] });
}

export function persistQueuedMove(clientId: string, toIndex: number): void {
  const state = getState();
  const sessionId = state.currentSessionId;
  if (sessionId === null || state.queuedMessages.some((message) => message.status === "sending"))
    return;
  const members = new Set(state.queuedMessages.map((message) => message.clientId));
  const order = (plannedOrders.get(sessionId) ?? []).filter((id) => members.has(id));
  const planned = new Set(order);
  for (const id of members) if (!planned.has(id)) order.push(id);
  const fromIndex = order.indexOf(clientId);
  if (fromIndex < 0 || toIndex < 0 || toIndex >= order.length || fromIndex === toIndex) return;
  order.splice(fromIndex, 1);
  order.splice(toIndex, 0, clientId);
  plannedOrders.set(sessionId, order);
  void runQueueWrite(sessionId, async () => {
    try {
      const acknowledged = await reorderQueuedMessagesApi(sessionId, order);
      uncertainOrders.delete(sessionId);
      applyQueueOrder(
        sessionId,
        acknowledged.messages.map((message) => message.client_id)
      );
    } catch (error) {
      uncertainOrders.add(sessionId);
      try {
        const actual = await listQueuedMessagesApi(sessionId);
        applyQueueOrder(
          sessionId,
          actual.messages.map((message) => message.client_id)
        );
        const ids = new Set(actual.messages.map((message) => message.client_id));
        if (
          getState().currentSessionId !== sessionId ||
          getState().queuedMessages.every((message) => ids.has(message.clientId))
        ) {
          uncertainOrders.delete(sessionId);
        }
      } catch {}
      if (getState().currentSessionId === sessionId)
        getState().appendLocalMessage({
          id: crypto.randomUUID(),
          role: UI_ROLE.error,
          content: userErrorText(error, "Could not save queue order")
        });
    } finally {
      if (plannedOrders.get(sessionId) === order) plannedOrders.delete(sessionId);
    }
  });
}

let queueReadGeneration = 0;

export async function fetchQueuedMessages(sessionId: string): Promise<void> {
  const generation = ++queueReadGeneration;
  if (queueWrites.has(sessionId)) await waitForQueueWrites(sessionId);
  const initialQueue = getState().queuedMessages;
  let queued;
  try {
    queued = await listQueuedMessagesApi(sessionId);
  } catch {
    return;
  }
  const current = getState();
  if (
    generation !== queueReadGeneration ||
    current.currentSessionId !== sessionId ||
    current.queuedMessages !== initialQueue
  )
    return;
  uncertainOrders.delete(sessionId);
  getState().hydrateQueuedMessages(
    queued.messages.map((message) => ({
      clientId: message.client_id,
      text: message.message,
      ...(message.images.length === 0
        ? {}
        : {
            images: message.images.map((image) => ({
              mediaType: image.media_type,
              data: image.data
            }))
          }),
      ...(message.sent_from === undefined ? {} : { sentFrom: message.sent_from }),
      ...(message.failed_reason === undefined ? {} : { failedReason: message.failed_reason }),
      status: message.failed_reason === undefined ? ("pending" as const) : ("failed" as const),
      enqueuedAt: Date.parse(message.enqueued_at)
    }))
  );
}

export function queueRestoreVerdict(input: {
  sameSession: boolean;
  alreadyQueued: boolean;
  queueLength: number;
}): "restore" | "stale" | "full" {
  if (!input.sameSession || input.alreadyQueued) return "stale";
  return input.queueLength >= QUEUE_CAP ? "full" : "restore";
}
