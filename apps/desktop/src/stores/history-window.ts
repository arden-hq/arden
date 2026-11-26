import type { StoreSet } from "@/stores/store-set";
import { UI_ROLE } from "@/stores/message-types";
import { isActivityContinuationMessage } from "@/domain/chat/messageVisibility";
import { replaceEqualDeep, shareMapValues } from "@/lib/data/structuralSharing";
import type { ActivityItem } from "@/stores/activity-types";
import type { Actions, State } from "@/stores/types";
import type { UiMessage } from "@/stores/message-types";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { commitRebuilt } from "@/stores/transcript-commit";
import { carryTurnWork, carryTurnWorkRequests } from "@/stores/turn-work";
import type { HistoryPage } from "@/api/chat";
import { normalizeActivityGroups } from "@/stores/session-cache";
import {
  HISTORY_PAGE_MERGE_MODE,
  reduceHistoryLoadSucceeded,
  reduceHistoryPageLoading
} from "@/stores/session-view";
import { reduceQueuedMessagesPersisted } from "@/stores/queued-lifecycle";
import {
  pendingSteerMessages,
  reduceCanonicalPendingSteers,
  tryPersistPendingSteers
} from "@/stores/pending-steers";
import {
  fencedCanonicalOrder,
  overlayLocalRows,
  type LocalTranscript
} from "@/stores/local-transcript";

export function mergePagedHistoryMessage(
  existing: UiMessage | undefined,
  incoming: UiMessage
): UiMessage {
  if (existing?.role !== UI_ROLE.activity || incoming.role !== UI_ROLE.activity) return incoming;
  return {
    ...incoming,
    activity: {
      ...incoming.activity,
      items: mergePagedActivityItems(existing.activity.items, incoming.activity.items)
    }
  };
}

function mergePagedActivityItems(
  existingItems: ActivityItem[],
  incomingItems: ActivityItem[]
): ActivityItem[] {
  const items = existingItems.slice();
  const indexById = new Map(items.map((item, index) => [item.id, index] as const));
  for (const incoming of incomingItems) {
    const index = indexById.get(incoming.id);
    if (index === undefined) {
      indexById.set(incoming.id, items.length);
      items.push(incoming);
      continue;
    }
    const existing = items[index];
    if (existing === undefined) continue;
    const sourceRefs = mergeSourceRefs(incoming.sourceRefs, existing.sourceRefs);
    items[index] = { ...existing, ...incoming, sourceRefs };
  }
  return items;
}

function activeActivityIdFromMessages(messages: UiMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === undefined || isActivityContinuationMessage(message)) continue;
    return message.role === UI_ROLE.activity && !message.activity.done ? message.id : null;
  }
  return null;
}

export function overlayPendingSteers(
  messages: Map<string, UiMessage>,
  order: string[],
  pendingMessages: UiMessage[]
): { messages: Map<string, UiMessage>; order: string[] } {
  const missing = pendingMessages.filter((message) => !messages.has(message.id));
  if (missing.length === 0) return { messages, order };
  const overlaidMessages = new Map(messages);
  for (const message of missing) overlaidMessages.set(message.id, message);
  return {
    messages: overlaidMessages,
    order: [...order, ...missing.map((message) => message.id)]
  };
}

type HistoryWindowMode =
  | { readonly kind: "replace" }
  | { readonly kind: "prepend" }
  | { readonly kind: "append"; readonly activeActivityId: string | null };

function mergeHistoryWindow(
  state: State,
  messages: UiMessage[],
  page: HistoryPage | undefined,
  mode: HistoryWindowMode
): Partial<State> {
  const replacement =
    mode.kind === HISTORY_PAGE_MERGE_MODE.replace
      ? replacementWindow(state, messages, page)
      : undefined;
  const window = replacement ?? pagedWindow(state, messages, mode);
  const sessionView = state.currentSessionId
    ? reduceHistoryLoadSucceeded(state.sessionView, state.currentSessionId, page, mode.kind)
    : state.sessionView;
  const normalized = normalizeActivityGroups(
    window.messages,
    window.order,
    window.activeActivityId
  );
  const turnWork = carryTurnWork(state, normalized.messages);
  const shared = shareMapValues(state.messages, normalized.messages);
  const sharedOrder = replaceEqualDeep(state.order, normalized.order);
  const unchanged = shared === state.messages && sharedOrder === state.order;
  const transcript = unchanged ? {} : commitRebuilt(state, shared, sharedOrder);
  if (replacement === undefined) {
    return {
      sessionView,
      activeActivityId: normalized.activeActivityId,
      ...transcript,
      ...(unchanged ? {} : { turnWork })
    };
  }
  const { pendingSteers, persistedIds } = replacement.replaced;
  return {
    sessionView,
    localTranscript: replacement.localTranscript,
    turnWorkRequests: carryTurnWorkRequests(state.turnWorkRequests, normalized.messages),
    activeActivityId: normalized.activeActivityId,
    ...(pendingSteers === state.pendingSteers ? {} : { pendingSteers }),
    ...transcript,
    ...(unchanged
      ? {}
      : {
          turnWork,
          inputTakenRunId: null
        }),
    ...reduceQueuedMessagesPersisted(state, persistedIds)
  };
}

interface HistoryWindow {
  messages: Map<string, UiMessage>;
  order: string[];
  activeActivityId: string | null;
}

interface ReplacementWindow extends HistoryWindow {
  localTranscript: LocalTranscript;
  replaced: { pendingSteers: State["pendingSteers"]; persistedIds: Set<string> };
}

function replacementWindow(
  state: State,
  messages: UiMessage[],
  page: HistoryPage | undefined
): ReplacementWindow {
  const map = new Map<string, UiMessage>();
  const order: string[] = [];
  for (const message of messages) {
    map.set(message.id, message);
    order.push(message.id);
  }
  const persistedIds = new Set(order);
  const pendingSteers = state.currentSessionId
    ? reduceCanonicalPendingSteers(state.pendingSteers, {
        sessionId: state.currentSessionId,
        canonicalIds: persistedIds
      })
    : state.pendingSteers;
  if (pendingSteers !== state.pendingSteers && !tryPersistPendingSteers(pendingSteers)) {
    console.warn("[arden] Could not update pending steer recovery storage");
  }
  const local = overlayLocalRows(state.localTranscript, map, order, {
    previousOrder: state.order,
    activeRunId: state.currentRunId,
    historyComplete: page?.has_more_before === false && page?.has_more_after === false
  });
  const pendingMessages = pendingSteerMessages(pendingSteers, state.currentSessionId);
  const overlaid = overlayPendingSteers(local.rows, local.order, pendingMessages);
  return {
    ...overlaid,
    localTranscript: local.local,
    activeActivityId: activeActivityIdFromMessages([...messages, ...pendingMessages]),
    replaced: { pendingSteers, persistedIds }
  };
}

function pagedWindow(state: State, messages: UiMessage[], mode: HistoryWindowMode): HistoryWindow {
  const map = new Map(state.messages);
  const ids: string[] = [];
  const replacedShells = new Set<string>();
  for (const message of messages) {
    const existing = map.get(message.id);
    if (
      mode.kind === HISTORY_PAGE_MERGE_MODE.prepend &&
      existing?.role === UI_ROLE.user &&
      existing.turnShell
    ) {
      map.set(message.id, message);
      replacedShells.add(message.id);
      ids.push(message.id);
      continue;
    }
    map.set(message.id, existing ? mergePagedHistoryMessage(message, existing) : message);
    if (!existing) ids.push(message.id);
  }
  if (mode.kind === HISTORY_PAGE_MERGE_MODE.append) {
    const order = [...state.order, ...ids];
    const visible = fencedCanonicalOrder(state.localTranscript, order);
    const visibleIds = new Set(visible);
    for (const id of order) if (!visibleIds.has(id)) map.delete(id);
    return {
      messages: map,
      order: visible,
      activeActivityId: mode.activeActivityId ?? state.activeActivityId
    };
  }
  const baseOrder =
    replacedShells.size === 0 ? state.order : state.order.filter((id) => !replacedShells.has(id));
  const order = [...ids, ...baseOrder];
  const visible = fencedCanonicalOrder(state.localTranscript, order);
  const visibleIds = new Set(visible);
  for (const id of order) if (!visibleIds.has(id)) map.delete(id);
  return { messages: map, order: visible, activeActivityId: state.activeActivityId };
}

type HistoryActions = Pick<
  Actions,
  "setHistory" | "prependHistory" | "appendHistoryPage" | "setHistoryLoading"
>;

export function createHistoryActions(set: StoreSet): HistoryActions {
  return {
    setHistory: (messages, page) =>
      set((state) =>
        mergeHistoryWindow(state, messages, page, { kind: HISTORY_PAGE_MERGE_MODE.replace })
      ),
    prependHistory: (messages, page) =>
      set((state) =>
        mergeHistoryWindow(state, messages, page, { kind: HISTORY_PAGE_MERGE_MODE.prepend })
      ),
    appendHistoryPage: (messages, page, activeActivityId) =>
      set((state) =>
        mergeHistoryWindow(state, messages, page, {
          kind: HISTORY_PAGE_MERGE_MODE.append,
          activeActivityId
        })
      ),
    setHistoryLoading: (direction, loading) =>
      set((state) => ({
        sessionView: reduceHistoryPageLoading(state.sessionView, direction, loading)
      }))
  };
}
