import { activityItemsOf } from "@/stores/activity-item";
import { buildTranscriptDisplay, withTranscriptDisplayRows } from "@/stores/transcript-display";
import type { ActivityItem } from "@/stores/activity-types";
import type { State } from "@/stores/types";
import type { UiMessage } from "@/stores/message-types";

export type TranscriptCommitted = Pick<
  State,
  "messages" | "order" | "transcriptDisplay" | "activityItemIndex" | "activityChildrenIndex"
>;

export interface TranscriptChange {
  readonly messages: Map<string, UiMessage>;
  readonly order: string[] | null;
  readonly changed: Iterable<string> | null;
}

export function commitTranscript(
  state: TranscriptCommitted,
  change: TranscriptChange
): TranscriptCommitted {
  const order = change.order ?? state.order;
  const incremental =
    change.changed === null ? undefined : commitChangedRows(state, change.messages, change.changed);
  if (incremental !== undefined) return { messages: change.messages, order, ...incremental };
  const activityItemIndex = new Map<string, string>();
  const activityChildrenIndex = new Map<string, string[]>();
  for (const [id, message] of change.messages) {
    for (const item of activityItemsOf(message)) {
      activityItemIndex.set(item.id, id);
      if (!activityChildrenIndex.has(item.id)) activityChildrenIndex.set(item.id, []);
      if (item.parentToolId) {
        const list = activityChildrenIndex.get(item.parentToolId) ?? [];
        list.push(item.id);
        activityChildrenIndex.set(item.parentToolId, list);
      }
    }
  }
  return {
    messages: change.messages,
    order,
    transcriptDisplay: buildTranscriptDisplay(change.messages),
    activityItemIndex,
    activityChildrenIndex
  };
}

export const commitRebuilt = (
  state: TranscriptCommitted,
  messages: Map<string, UiMessage>,
  order: string[] | null
): TranscriptCommitted => commitTranscript(state, { messages, order, changed: null });

export const commitChanged = (
  state: TranscriptCommitted,
  messages: Map<string, UiMessage>,
  changed: Iterable<string>
): TranscriptCommitted => commitTranscript(state, { messages, order: null, changed });

function commitChangedRows(
  state: TranscriptCommitted,
  messages: ReadonlyMap<string, UiMessage>,
  changedIds: Iterable<string>
): Omit<TranscriptCommitted, "messages" | "order"> | undefined {
  const rows: UiMessage[] = [];
  let itemIndex = state.activityItemIndex;
  let childIndex = state.activityChildrenIndex;
  const writeItems = () =>
    itemIndex === state.activityItemIndex ? (itemIndex = new Map(itemIndex)) : itemIndex;
  const writeChildren = () =>
    childIndex === state.activityChildrenIndex ? (childIndex = new Map(childIndex)) : childIndex;

  for (const id of changedIds) {
    const row = messages.get(id);
    if (row === undefined) return undefined;
    rows.push(row);
    const heldItems = activityItemsOf(state.messages.get(id));
    const nextItems = activityItemsOf(row);
    if (heldItems === nextItems) continue;
    const heldById = new Map(heldItems.map((item) => [item.id, item] as const));
    let seenNewWithParent = false;
    for (const item of nextItems) {
      const before = heldById.get(item.id);
      heldById.delete(item.id);
      if (before !== undefined && before.parentToolId !== item.parentToolId) return undefined;
      if (before === undefined && item.parentToolId) {
        seenNewWithParent = true;
        const existing = childIndex.get(item.parentToolId);
        const lastSibling = existing?.[existing.length - 1];
        if (lastSibling !== undefined && itemIndex.get(lastSibling) !== row.id) return undefined;
      } else if (seenNewWithParent && item.parentToolId) {
        return undefined;
      }
      if (itemIndex.get(item.id) !== row.id) writeItems().set(item.id, row.id);
      indexChildParent(childIndex, writeChildren, item, before);
    }
    if (heldById.size > 0) return undefined;
  }
  return {
    transcriptDisplay: withTranscriptDisplayRows(state.transcriptDisplay, rows),
    activityItemIndex: itemIndex,
    activityChildrenIndex: childIndex
  };
}

function indexChildParent(
  read: Map<string, string[]>,
  write: () => Map<string, string[]>,
  item: ActivityItem,
  before: ActivityItem | undefined
): void {
  if (!read.has(item.id)) write().set(item.id, []);
  if (before !== undefined && before.parentToolId === item.parentToolId) return;
  if (before?.parentToolId) {
    const remaining = (read.get(before.parentToolId) ?? []).filter((id) => id !== item.id);
    if (remaining.length > 0) write().set(before.parentToolId, remaining);
    else if (read.has(before.parentToolId)) write().delete(before.parentToolId);
  }
  if (item.parentToolId) {
    const children = read.get(item.parentToolId) ?? [];
    if (!children.includes(item.id)) write().set(item.parentToolId, [...children, item.id]);
  }
}
