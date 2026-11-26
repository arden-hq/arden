import { QUEUE_CAP } from "@/stores/queue-cap";
import { QUEUED_STATUS, type QueuedMessage } from "@/stores/queue-types";
import { type State } from "@/stores/types";
import { type RunLifecyclePatch } from "@/stores/run-lifecycle";

export function reduceQueuedMessageAdded(state: State, message: QueuedMessage): RunLifecyclePatch {
  return state.queuedMessages.length >= QUEUE_CAP
    ? {}
    : { queuedMessages: [...state.queuedMessages, message] };
}

export function reduceQueuedMessageStatus(
  state: State,
  clientId: string,
  status: typeof QUEUED_STATUS.sending | typeof QUEUED_STATUS.failed
): RunLifecyclePatch {
  return {
    queuedMessages: state.queuedMessages.map((message): QueuedMessage => {
      if (message.clientId !== clientId) return message;
      const { clientId: id, text, images, sentFrom, enqueuedAt } = message;
      const base = { clientId: id, text, images, sentFrom, enqueuedAt };
      return status === QUEUED_STATUS.sending
        ? { ...base, status }
        : { ...base, status, failedReason: null };
    })
  };
}

export function reduceQueuedMessageRemoved(state: State, clientId: string): RunLifecyclePatch {
  return {
    queuedMessages: state.queuedMessages.filter((message) => message.clientId !== clientId)
  };
}

export function reduceQueuedMessagesHydrated(
  state: State,
  queued: QueuedMessage[]
): RunLifecyclePatch {
  const sending = state.queuedMessages.filter(
    (message) => message.status === QUEUED_STATUS.sending
  );
  const sendingIds = new Set(sending.map((message) => message.clientId));
  return {
    queuedMessages: [
      ...sending,
      ...queued.filter((message) => !sendingIds.has(message.clientId))
    ].slice(0, 10)
  };
}

export function reduceQueuedMessagesPersisted(
  state: State,
  persistedIds: Set<string>
): RunLifecyclePatch {
  return {
    queuedMessages: state.queuedMessages.filter((message) => !persistedIds.has(message.clientId))
  };
}
