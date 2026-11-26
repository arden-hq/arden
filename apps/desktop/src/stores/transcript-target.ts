import { UI_ROLE } from "@/stores/message-types";
import { buildActivityItemIndex } from "@/stores/transcript-commit";
import type { TranscriptProjectionTarget } from "@/stores/transcript-projection-types";
import {
  withActivityClosedBy,
  withAppendedActivityItem,
  withFinalizedActivity,
  withMergedActivityItem,
  withoutDiscarded,
  withRowOver
} from "@/stores/transcript-rows";
import { activityItemsOf } from "@/stores/activity-item";
import type { UiMessage, UiMessageSource } from "@/stores/message-types";

interface DraftTranscriptTarget extends TranscriptProjectionTarget {
  activeActivityId: string | null;
  currentTurnId: string | null;
  currentRunId: string | null;
}

export function createTranscriptTarget(initial: ReadonlyArray<UiMessage> = []): {
  readonly target: DraftTranscriptTarget;
  readonly source: (source: Partial<UiMessageSource>) => void;
  readonly items: () => UiMessage[];
  readonly takeChanges: () => {
    readonly changed: ReadonlyMap<string, UiMessage>;
    readonly removed: ReadonlySet<string>;
    readonly inserted: ReadonlyArray<{ readonly id: string; readonly beforeId: string | null }>;
    readonly activityChanged: boolean;
    readonly activeActivityId: string | null;
  };
} {
  let source: Partial<UiMessageSource> = {};
  const messages = new Map<string, UiMessage>();
  const order: string[] = [];
  const activityItemIndex = new Map<string, string>();
  const changed = new Map<string, UiMessage>();
  const removed = new Set<string>();
  const inserted: Array<{ id: string; beforeId: string | null }> = [];
  let activityChanged = false;
  const put = (message: UiMessage): void => {
    messages.set(message.id, message);
    changed.set(message.id, message);
    removed.delete(message.id);
    for (const item of activityItemsOf(message)) activityItemIndex.set(item.id, message.id);
  };
  const insert = (message: UiMessage, beforeId: string | null = null): void => {
    const existing = messages.get(message.id);
    put(existing ? withRowOver(existing, message) : { ...message, ...source });
    if (existing) return;
    inserted.push({ id: message.id, beforeId });
    const index = beforeId === null ? -1 : order.indexOf(beforeId);
    if (index < 0) order.push(message.id);
    else order.splice(index, 0, message.id);
  };
  const target: DraftTranscriptTarget = {
    messages,
    order,
    activityItemIndex,
    activeActivityId: null,
    currentTurnId: null,
    currentRunId: null,
    appendMessage: (message) => {
      const closed = messages.has(message.id)
        ? undefined
        : withActivityClosedBy(
            target.activeActivityId === null ? undefined : messages.get(target.activeActivityId),
            message
          );
      if (closed) {
        put(closed);
        target.activeActivityId = null;
        activityChanged = true;
      }
      insert(message);
    },
    insertMessageBefore: insert,
    mutateMessage: (id, patch) => {
      const existing = messages.get(id);
      if (existing) put({ ...existing, ...patch });
    },
    setActiveActivityId: (id) => {
      if (target.activeActivityId !== id) activityChanged = true;
      target.activeActivityId = id;
    },
    appendActivityItem: (id, item) => {
      const existing = messages.get(id);
      const message = existing && withAppendedActivityItem(existing, item);
      if (message) put(message);
    },
    mergeActivityItem: (id, patch) => {
      const messageId = activityItemIndex.get(id);
      const existing = messageId === undefined ? undefined : messages.get(messageId);
      const message = existing && withMergedActivityItem(existing, id, patch);
      if (!message) return false;
      put(message);
      return true;
    },
    finalizeActivity: (id, label, interrupted) => {
      const existing = messages.get(id);
      const message = existing && withFinalizedActivity(existing, label, interrupted);
      if (message) put(message);
    },
    discardMessagesAndActivityItems: (messageIds, itemIds) => {
      const rows = withoutDiscarded(messages, order, messageIds, itemIds);
      if (rows === undefined) return;
      for (const id of messages.keys()) {
        if (!rows.messages.has(id)) {
          removed.add(id);
          changed.delete(id);
        }
      }
      for (const [id, row] of rows.messages) {
        if (messages.get(id) !== row) changed.set(id, row);
      }
      messages.clear();
      for (const [id, message] of rows.messages) messages.set(id, message);
      order.splice(0, order.length, ...rows.order);
      activityItemIndex.clear();
      for (const [id, owner] of buildActivityItemIndex(messages)) activityItemIndex.set(id, owner);
    },
    upsertTodoList: insert
  };
  for (const message of initial) insert(message);
  target.activeActivityId =
    initial.findLast((message) => message.role === UI_ROLE.activity && !message.activity.done)
      ?.id ?? null;
  return {
    target,
    source: (next) => {
      source = next;
      target.currentTurnId = next.turnId ?? null;
    },
    items: () =>
      order.flatMap((id) => {
        const message = messages.get(id);
        return message === undefined ? [] : [message];
      }),
    takeChanges: () => {
      const result = {
        changed: new Map(changed),
        removed: new Set(removed),
        inserted: [...inserted],
        activityChanged,
        activeActivityId: target.activeActivityId
      };
      changed.clear();
      removed.clear();
      inserted.length = 0;
      activityChanged = false;
      return result;
    }
  };
}
