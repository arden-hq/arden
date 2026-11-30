import type { HistoryPage } from "@/api/chat";
import { replaceEqualDeep, shareMapValues } from "@/lib/data/structuralSharing";
import type { ActivityItem } from "@/stores/activity-types";
import {
  fencedCanonicalOrder,
  overlayLocalRows,
  type LocalTranscript
} from "@/stores/local-transcript";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import {
  pendingSteerMessages,
  reduceCanonicalPendingSteers,
  tryPersistPendingSteers
} from "@/stores/pending-steers";
import { reduceHistoryLoadSucceeded, reduceHistoryPageLoading } from "@/stores/session-view";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { commitRebuilt } from "@/stores/transcript-commit";
import { carryTurnWork, carryTurnWorkRequests } from "@/stores/turn-work";
import type { Actions, State, StoreSet } from "@/stores/types";

export function mergePagedHistoryMessage(
  existing: UiMessage | undefined,
  incoming: UiMessage
): UiMessage {
  if (existing?.role !== UI_ROLE.activity || incoming.role !== UI_ROLE.activity) return incoming;
  const items = existing.activity.items.slice();
  const byId = new Map(items.map((item, i) => [item.id, i] as const));
  for (const item of incoming.activity.items) {
    const idx = byId.get(item.id);
    if (idx === undefined) {
      byId.set(item.id, items.length);
      items.push(item);
    } else if (items[idx]) {
      items[idx] = {
        ...items[idx],
        ...item,
        sourceRefs: mergeSourceRefs(item.sourceRefs, items[idx].sourceRefs)
      } satisfies ActivityItem;
    }
  }
  return { ...incoming, activity: { ...incoming.activity, items } };
}

export function overlayPendingSteers(
  messages: Map<string, UiMessage>,
  order: string[],
  pendingMessages: UiMessage[]
): { messages: Map<string, UiMessage>; order: string[] } {
  const missing = pendingMessages.filter((message) => !messages.has(message.id));
  if (missing.length === 0) return { messages, order };
  const next = new Map(messages);
  for (const message of missing) next.set(message.id, message);
  return { messages: next, order: [...order, ...missing.map((m) => m.id)] };
}

type HistoryWindowMode =
  | { readonly kind: "replace" }
  | { readonly kind: "refresh"; readonly olderIds: readonly string[] }
  | { readonly kind: "prepend" }
  | { readonly kind: "append"; readonly activeActivityId: string | null };

function olderLoadedRows(state: State, messages: UiMessage[], page: HistoryPage | undefined) {
  const view = state.sessionView;
  const first = messages[0];
  if (
    page?.has_more_before !== true ||
    first === undefined ||
    state.currentSessionId === null ||
    view.historyLoadedFor !== state.currentSessionId ||
    view.historyLoadedVisit !== view.historyVisit
  )
    return [];
  const at = state.order.indexOf(first.id);
  if (at <= 0) return [];
  const pendingIds = new Set(
    pendingSteerMessages(state.pendingSteers, state.currentSessionId).map((m) => m.id)
  );
  return state.order
    .slice(0, at)
    .filter(
      (id) => state.messages.has(id) && !state.localTranscript.rows.has(id) && !pendingIds.has(id)
    );
}

function replaceMode(
  state: State,
  messages: UiMessage[],
  page: HistoryPage | undefined
): HistoryWindowMode {
  const olderIds = olderLoadedRows(state, messages, page);
  return olderIds.length === 0 ? { kind: "replace" } : { kind: "refresh", olderIds };
}

function mergeHistoryWindow(
  state: State,
  messages: UiMessage[],
  page: HistoryPage | undefined,
  mode: HistoryWindowMode
): Partial<State> {
  const sessionView = state.currentSessionId
    ? reduceHistoryLoadSucceeded(state.sessionView, state.currentSessionId, page, mode.kind)
    : state.sessionView;

  let nextMessages: Map<string, UiMessage>;
  let nextOrder: string[];
  let activeActivityId = state.activeActivityId;
  let localTranscript: LocalTranscript | undefined;
  let pendingSteers = state.pendingSteers;
  let persistedIds: Set<string> | undefined;

  if (mode.kind === "replace" || mode.kind === "refresh") {
    const older = mode.kind === "refresh" ? mode.olderIds : [];
    const map = new Map<string, UiMessage>();
    for (const id of older) {
      const kept = state.messages.get(id);
      if (kept) map.set(id, kept);
    }
    for (const message of messages) map.set(message.id, message);
    const order = [...older, ...messages.map((m) => m.id)];
    persistedIds = new Set(order);
    if (state.currentSessionId) {
      pendingSteers = reduceCanonicalPendingSteers(state.pendingSteers, {
        sessionId: state.currentSessionId,
        canonicalIds: persistedIds
      });
      if (pendingSteers !== state.pendingSteers && !tryPersistPendingSteers(pendingSteers))
        console.warn("[arden] Could not update pending steer recovery storage");
    }
    let syncedLocalRows: Map<string, UiMessage> | undefined;
    for (const [id, row] of state.localTranscript.rows) {
      const current = state.messages.get(id);
      if (current && current !== row && !map.has(id)) {
        syncedLocalRows ??= new Map(state.localTranscript.rows);
        syncedLocalRows.set(id, current);
      }
    }
    const localSource =
      syncedLocalRows === undefined
        ? state.localTranscript
        : { ...state.localTranscript, rows: syncedLocalRows };
    const local = overlayLocalRows(localSource, map, order, {
      previousOrder: state.order,
      activeRunId: state.currentRunId,
      historyComplete:
        page !== undefined && !sessionView.historyHasMoreBefore && !sessionView.historyHasMoreAfter
    });
    const pendingMessages = pendingSteerMessages(pendingSteers, state.currentSessionId);
    const overlaid = overlayPendingSteers(local.rows, local.order, pendingMessages);
    nextMessages = overlaid.messages;
    nextOrder = overlaid.order;
    localTranscript = local.local;
    const tail = [...messages, ...pendingMessages].findLast(
      (m) => m.role === UI_ROLE.activity || m.role === UI_ROLE.user || m.role === UI_ROLE.assistant
    );
    activeActivityId = tail?.role === UI_ROLE.activity && !tail.activity.done ? tail.id : null;
  } else {
    const map = new Map(state.messages);
    const ids: string[] = [];
    const replacedShells = new Set<string>();
    for (const message of messages) {
      const existing = map.get(message.id);
      if (mode.kind === "prepend" && existing?.role === UI_ROLE.user && existing.turnShell) {
        map.set(message.id, message);
        replacedShells.add(message.id);
        ids.push(message.id);
        continue;
      }
      if (!existing) {
        map.set(message.id, message);
        ids.push(message.id);
      } else {
        map.set(
          message.id,
          mode.kind === "append"
            ? mergePagedHistoryMessage(existing, message)
            : mergePagedHistoryMessage(message, existing)
        );
      }
    }
    const prior =
      replacedShells.size === 0 ? state.order : state.order.filter((id) => !replacedShells.has(id));
    const combined = mode.kind === "append" ? [...state.order, ...ids] : [...ids, ...prior];
    nextOrder = fencedCanonicalOrder(state.localTranscript, combined);
    const visible = new Set(nextOrder);
    for (const id of combined) if (!visible.has(id)) map.delete(id);
    nextMessages = map;
    if (mode.kind === "append") activeActivityId = mode.activeActivityId ?? state.activeActivityId;
  }

  const turnWork = carryTurnWork(state, nextMessages);
  const shared = shareMapValues(state.messages, nextMessages);
  const sharedOrder = replaceEqualDeep(state.order, nextOrder);
  const unchanged = shared === state.messages && sharedOrder === state.order;
  const transcript = unchanged ? {} : commitRebuilt(state, shared, sharedOrder);
  if (mode.kind === "prepend" || mode.kind === "append")
    return { sessionView, activeActivityId, ...transcript, ...(unchanged ? {} : { turnWork }) };
  return {
    sessionView,
    ...(localTranscript === undefined ? {} : { localTranscript }),
    turnWorkRequests: carryTurnWorkRequests(state.turnWorkRequests, nextMessages),
    activeActivityId,
    ...(pendingSteers === state.pendingSteers ? {} : { pendingSteers }),
    ...transcript,
    ...(unchanged ? {} : { turnWork, inputTakenRunId: null }),
    queuedMessages: state.queuedMessages.filter((m) => !persistedIds?.has(m.clientId))
  };
}

type HistoryActions = Pick<
  Actions,
  "setHistory" | "prependHistory" | "appendHistoryPage" | "setHistoryLoading"
>;

export function createHistoryActions(set: StoreSet): HistoryActions {
  return {
    setHistory: (messages, page) =>
      set((state) => mergeHistoryWindow(state, messages, page, replaceMode(state, messages, page))),
    prependHistory: (messages, page) =>
      set((state) => mergeHistoryWindow(state, messages, page, { kind: "prepend" })),
    appendHistoryPage: (messages, page, activeActivityId) =>
      set((state) =>
        mergeHistoryWindow(state, messages, page, { kind: "append", activeActivityId })
      ),
    setHistoryLoading: (direction, loading) =>
      set((state) => ({
        sessionView: reduceHistoryPageLoading(state.sessionView, direction, loading)
      }))
  };
}
