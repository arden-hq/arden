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
  if (incremental !== undefined) {
    return { messages: change.messages, order, ...incremental };
  }
  return {
    messages: change.messages,
    order,
    transcriptDisplay: buildTranscriptDisplay(change.messages),
    activityItemIndex: buildActivityItemIndex(change.messages),
    activityChildrenIndex: buildActivityChildrenIndex(change.messages)
  };
}

export function commitRebuilt(
  state: TranscriptCommitted,
  messages: Map<string, UiMessage>,
  order: string[] | null
): TranscriptCommitted {
  return commitTranscript(state, { messages, order, changed: null });
}

export function commitChanged(
  state: TranscriptCommitted,
  messages: Map<string, UiMessage>,
  changed: Iterable<string>
): TranscriptCommitted {
  return commitTranscript(state, { messages, order: null, changed });
}

export function sameOrder(next: readonly string[], previous: readonly string[]): boolean {
  return next.length === previous.length && next.every((id, index) => id === previous[index]);
}

export function changedRowIds(
  next: ReadonlyMap<string, UiMessage>,
  previous: ReadonlyMap<string, UiMessage>
): string[] {
  return [...next.keys()].filter((id) => next.get(id) !== previous.get(id));
}

type DerivedFields = Omit<TranscriptCommitted, "messages" | "order">;

function commitChangedRows(
  state: TranscriptCommitted,
  messages: ReadonlyMap<string, UiMessage>,
  changedIds: Iterable<string>
): DerivedFields | undefined {
  const rows: UiMessage[] = [];
  const itemIndex = lazyMap(state.activityItemIndex);
  const childIndex = lazyMap(state.activityChildrenIndex);
  for (const id of changedIds) {
    const row = messages.get(id);
    if (row === undefined) return undefined;
    rows.push(row);
    const held = state.messages.get(id);
    const heldItems = activityItemsOf(held);
    const nextItems = activityItemsOf(row);
    if (heldItems === nextItems) continue;
    const heldById = new Map(heldItems.map((item) => [item.id, item] as const));
    for (const item of nextItems) {
      const before = heldById.get(item.id);
      heldById.delete(item.id);
      if (itemIndex.read().get(item.id) !== row.id) itemIndex.write().set(item.id, row.id);
      indexChildParent(childIndex, item, before);
    }
    if (heldById.size > 0) return undefined;
  }
  return {
    transcriptDisplay: withTranscriptDisplayRows(state.transcriptDisplay, rows),
    activityItemIndex: itemIndex.read(),
    activityChildrenIndex: childIndex.read()
  };
}

function indexChildParent(
  index: LazyMap<string, string[]>,
  item: ActivityItem,
  before: ActivityItem | undefined
): void {
  if (!index.read().has(item.id)) index.write().set(item.id, []);
  if (before !== undefined && before.parentToolId === item.parentToolId) return;
  const previousParentId = before?.parentToolId;
  if (previousParentId) {
    const remaining = (index.read().get(previousParentId) ?? []).filter((id) => id !== item.id);
    if (remaining.length > 0) index.write().set(previousParentId, remaining);
    else if (index.read().has(previousParentId)) index.write().delete(previousParentId);
  }
  if (item.parentToolId) {
    const children = index.read().get(item.parentToolId) ?? [];
    if (!children.includes(item.id)) index.write().set(item.parentToolId, [...children, item.id]);
  }
}

interface LazyMap<K, V> {
  read: () => Map<K, V>;
  write: () => Map<K, V>;
}

function lazyMap<K, V>(held: Map<K, V>): LazyMap<K, V> {
  let current = held;
  return {
    read: () => current,
    write: () => {
      if (current === held) current = new Map(held);
      return current;
    }
  };
}

export function buildActivityItemIndex(
  messages: ReadonlyMap<string, UiMessage>
): Map<string, string> {
  const index = new Map<string, string>();
  for (const [id, message] of messages) {
    for (const item of activityItemsOf(message)) index.set(item.id, id);
  }
  return index;
}

function buildActivityChildrenIndex(
  messages: ReadonlyMap<string, UiMessage>
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const message of messages.values()) {
    for (const item of activityItemsOf(message)) {
      if (!index.has(item.id)) index.set(item.id, []);
      if (!item.parentToolId) continue;
      const children = index.get(item.parentToolId) ?? [];
      children.push(item.id);
      index.set(item.parentToolId, children);
    }
  }
  return index;
}
