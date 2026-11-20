import { UI_ROLE } from "@/stores/types";
import { withKeptCallFacts } from "@/stores/code-mode";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { activityItemOf } from "@/stores/activity-item";
import { isActivityContinuationMessage } from "@/domain/chat/messageVisibility";
import type { ActivityItem, ActivityItemPatch, ActivityLabel, UiMessage } from "@/stores/types";

export function withRowOver(existing: UiMessage, next: UiMessage): UiMessage {
  return Object.assign({}, existing, next);
}

export function withAppendedActivityItem(
  message: UiMessage,
  item: ActivityItem
): UiMessage | undefined {
  if (message.role !== UI_ROLE.activity) return undefined;
  const nextItem = item.status ? item : { ...item, status: "ongoing" as const };
  return {
    ...message,
    activity: {
      ...message.activity,
      done: false,
      label: "Calling",
      items: [...message.activity.items, nextItem]
    }
  };
}

export function withMergedActivityItem(
  message: UiMessage,
  itemId: string,
  patch: ActivityItemPatch
): UiMessage | undefined {
  if (message.role !== UI_ROLE.activity) return undefined;
  const index = message.activity.items.findIndex((item) => item.id === itemId);
  const existing = message.activity.items[index];
  if (existing === undefined) return undefined;
  const sourceRefs = mergeSourceRefs(existing.sourceRefs, patch.sourceRefs);
  const codeModeTrace =
    patch.codeModeTrace === undefined
      ? undefined
      : withKeptCallFacts(existing.codeModeTrace, patch.codeModeTrace);
  const nextItem = replaceEqualDeep(
    existing,
    activityItemOf({
      ...existing,
      ...patch,
      ...(sourceRefs === undefined ? {} : { sourceRefs }),
      ...(codeModeTrace === undefined ? {} : { codeModeTrace })
    })
  );
  if (nextItem === existing) return message;
  const items = message.activity.items.slice();
  items[index] = nextItem;
  return { ...message, activity: { ...message.activity, items } };
}

export function withFinalizedActivity(
  message: UiMessage,
  label: ActivityLabel,
  options: { readonly interrupted?: boolean }
): UiMessage | undefined {
  if (message.role !== UI_ROLE.activity) return undefined;
  return {
    ...message,
    activity: {
      ...message.activity,
      done: true,
      label,
      items: message.activity.items.map((item) => ({
        ...item,
        status: "executed" as const,
        ...(options.interrupted && item.result == null ? { error: true } : {})
      }))
    }
  };
}

export function withActivityClosedBy(
  open: UiMessage | undefined,
  appended: UiMessage
): UiMessage | undefined {
  if (open?.role !== UI_ROLE.activity || open.activity.done) return undefined;
  if (isActivityContinuationMessage(appended)) return undefined;
  return { ...open, activity: { ...open.activity, done: true, label: "Called" } };
}

export function withoutDiscarded(
  messages: ReadonlyMap<string, UiMessage>,
  order: readonly string[],
  messageIds: readonly string[],
  activityItemIds: readonly string[]
): { messages: Map<string, UiMessage>; order: string[] } | undefined {
  const discardedMessages = new Set(messageIds);
  const discardedItems = new Set(activityItemIds);
  const next = new Map(messages);
  let touched = false;
  for (const [id, message] of messages) {
    if (discardedMessages.has(id)) {
      next.delete(id);
      touched = true;
      continue;
    }
    if (message.role !== UI_ROLE.activity) continue;
    const items = message.activity.items.filter((item) => !discardedItems.has(item.id));
    if (items.length === message.activity.items.length) continue;
    touched = true;
    if (items.length === 0) next.delete(id);
    else next.set(id, { ...message, activity: { ...message.activity, items } });
  }
  if (!touched) return undefined;
  return { messages: next, order: order.filter((id) => next.has(id)) };
}

export function withIdBefore(
  order: readonly string[],
  id: string,
  beforeId: string | null
): string[] {
  const beforeIndex = beforeId === null ? -1 : order.indexOf(beforeId);
  if (beforeIndex < 0) return [...order, id];
  return [...order.slice(0, beforeIndex), id, ...order.slice(beforeIndex)];
}
