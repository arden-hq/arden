import { UI_ROLE } from "@/stores/types";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { approvalsStillAsked, connectionsStillAsked } from "@/stores/decision-receipts";
import type { StoreApi } from "zustand";
import { isActivityContinuationMessage } from "@/domain/chat/messageVisibility";
import { isActiveRunStatus } from "@arden-hq/protocol/runs";
import { replaceEqualDeep, shareMapValues } from "@/lib/data/structuralSharing";
import type { ActivityItem, Actions, State, UiMessage } from "@/stores/types";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { commitTranscript } from "@/stores/transcript-commit";
import { carryTurnWork, carryTurnWorkRequests } from "@/stores/turn-work";
import { withActivityClosedBy, withIdBefore, withoutDiscarded } from "@/stores/transcript-rows";
import type { HistoryPage } from "@/api/chat";
import {
  blankSessionView,
  initialUsage,
  normalizeActivityGroups,
  normalizeCachedSessionState,
  pickSessionScoped,
  putSessionCache,
  reduceUsageSnapshot,
  snapshotSession
} from "@/stores/session-cache";
import {
  reduceCachePreviewRestored,
  reduceHistoryLoadSucceeded,
  reduceHistoryPageLoading,
  reduceSessionSelected,
  reduceTranscriptReverted
} from "@/stores/session-view";
import { reduceOpenSpace } from "@/stores/spaces-domain";
import { reduceQueuedMessagesPersisted, reduceRunStatus } from "@/stores/run-lifecycle";
import { clearRetainedHistoryContext } from "@/stores/retained-history";
import {
  admitPendingSteer,
  pendingSteerMessages,
  reduceCanonicalPendingSteers,
  reducePendingSteerRemoved,
  tryPersistPendingSteers
} from "@/stores/pending-steers";
import { tryPersistChildChatDraft } from "@/stores/child-chat-draft";
import {
  fencedCanonicalOrder,
  overlayLocalRows,
  emptyLocalTranscript,
  withLocalRow,
  withoutLocalRow,
  type LocalTranscript
} from "@/stores/local-transcript";

type StoreSet = StoreApi<State & Actions>["setState"];

function mergePagedHistoryMessage(existing: UiMessage | undefined, incoming: UiMessage): UiMessage {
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
    items[index] = {
      ...existing,
      ...incoming,
      ...(sourceRefs === undefined ? {} : { sourceRefs })
    };
  }
  return items;
}

function shareSessionRows(
  prev: import("@/api/types").SessionListItem[],
  next: import("@/api/types").SessionListItem[]
): import("@/api/types").SessionListItem[] {
  const byId = new Map(prev.map((row) => [row.session_id, row]));
  let identical = prev.length === next.length;
  const shared = next.map((row, i) => {
    const existing = byId.get(row.session_id);
    const value = existing === undefined ? row : replaceEqualDeep(existing, row);
    if (value !== prev[i]) identical = false;
    return value;
  });
  return identical ? prev : shared;
}

function activeRunsFromSessions(sessions: import("@/api/types").SessionListItem[]) {
  return sessions
    .filter((session) => session.active_run_id && isActiveRunStatus(session.run_status))
    .map((session) => ({
      runId: session.active_run_id,
      turnId: session.active_turn_id,
      sessionId: session.session_id,
      status: session.run_status
    }));
}

function contextReading(next: number | null | undefined, current: number): number {
  return next ?? current;
}

function activeActivityIdFromMessages(messages: UiMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === undefined || isActivityContinuationMessage(message)) continue;
    return message.role === UI_ROLE.activity && !message.activity.done ? message.id : null;
  }
  return null;
}

function overlayPendingSteers(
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
  /** An older page: retained context, the held rows win an overlap. */
  | { readonly kind: "prepend" }
  /** A newer page: retained context, like a prepended one. */
  | { readonly kind: "append"; readonly activeActivityId: string | null | undefined };

function mergeHistoryWindow(
  state: State,
  messages: UiMessage[],
  page: HistoryPage | undefined,
  mode: HistoryWindowMode
): Partial<State> {
  const window =
    mode.kind === "replace"
      ? replacementWindow(state, messages, page)
      : pagedWindow(state, messages, mode);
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
  const transcript = unchanged
    ? {}
    : commitTranscript(state, { messages: shared, order: sharedOrder });
  if (window.replaced === undefined) {
    return {
      sessionView,
      ...(window.localTranscript === undefined ? {} : { localTranscript: window.localTranscript }),
      activeActivityId: normalized.activeActivityId,
      ...transcript,
      ...(unchanged ? {} : { turnWork })
    };
  }
  const { pendingSteers, persistedIds } = window.replaced;
  return {
    sessionView,
    ...(window.localTranscript === undefined ? {} : { localTranscript: window.localTranscript }),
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
  localTranscript?: LocalTranscript;
  replaced?: { pendingSteers: State["pendingSteers"]; persistedIds: Set<string> };
}

function replacementWindow(
  state: State,
  messages: UiMessage[],
  page: HistoryPage | undefined
): HistoryWindow {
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

function pagedWindow(
  state: State,
  messages: UiMessage[],
  mode: Exclude<HistoryWindowMode, { kind: "replace" }>
): HistoryWindow {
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
    map.set(message.id, existing ? mergePagedHistoryMessage(message, existing) : message);
    if (!existing) ids.push(message.id);
  }
  if (mode.kind === "append") {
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

function appendVisibleMessage(state: State, message: UiMessage): Partial<State> {
  const messages = new Map(state.messages);
  const existing = state.messages.has(message.id);
  const closed = existing
    ? undefined
    : withActivityClosedBy(
        state.activeActivityId === null ? undefined : state.messages.get(state.activeActivityId),
        message
      );
  if (closed) messages.set(closed.id, closed);
  messages.set(message.id, message);
  const changed = closed ? [closed.id, message.id] : [message.id];
  if (existing) return commitTranscript(state, { messages, changed });
  return {
    ...commitTranscript(state, { messages, order: [...state.order, message.id], changed }),
    ...(closed ? { activeActivityId: null } : {})
  };
}

type ConversationActions = Pick<
  Actions,
  | "setSessions"
  | "prependSession"
  | "patchSession"
  | "syncActiveRuns"
  | "setCurrentSession"
  | "beginNewChatDraft"
  | "addPendingSteer"
  | "removePendingSteer"
  | "setHistory"
  | "prependHistory"
  | "appendHistoryPage"
  | "setHistoryLoading"
  | "appendMessage"
  | "appendLocalMessage"
  | "removeLocalMessage"
  | "clearLocalTranscript"
  | "hydrateTurnWork"
  | "trimLiveWork"
  | "setTurnWorkRequest"
  | "setTurnUi"
  | "insertMessageBefore"
  | "mutateMessage"
  | "discardMessagesAndActivityItems"
  | "upsertTodoList"
  | "truncateFrom"
  | "setConnected"
  | "setError"
  | "setEditingId"
  | "setAgentChatPeek"
  | "setChildChatDraft"
  | "resetUsage"
  | "accumulateUsage"
  | "updateLiveUsage"
  | "hydrateUsageSnapshot"
>;

export function createConversationActions(set: StoreSet): ConversationActions {
  return {
    setSessions: (sessions) =>
      set((state) => {
        const shared = shareSessionRows(state.sessions, sessions);
        return {
          ...(shared === state.sessions ? {} : { sessions: shared }),
          ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(shared) })
        };
      }),
    prependSession: (session) =>
      set((state) => {
        if (state.sessions.some((existing) => existing.session_id === session.session_id))
          return {};
        const sessions = [session, ...state.sessions];
        return {
          sessions,
          ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(sessions) })
        };
      }),
    patchSession: (session) =>
      set((state) => {
        const index = state.sessions.findIndex((row) => row.session_id === session.session_id);
        if (index === -1) {
          const sessions = [session, ...state.sessions];
          return {
            sessions,
            ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(sessions) })
          };
        }
        const existing = state.sessions[index];
        const merged = replaceEqualDeep(existing, { ...existing, ...session });
        if (merged === existing) return {};
        const sessions = state.sessions.with(index, merged);
        return {
          sessions,
          ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(sessions) })
        };
      }),
    syncActiveRuns: (runs) => set((state) => reduceRunStatus(state, { activeRuns: runs })),
    setCurrentSession: (currentSessionId) => {
      set((state) => {
        const recordedSpaceKey = selectSessionSpaceKey(state, currentSessionId);
        const sessionSpaceKey =
          recordedSpaceKey === undefined ? state.spaces.openSpaceKey : recordedSpaceKey;
        const spaces =
          state.spaces.openSpaceKey === sessionSpaceKey
            ? state.spaces
            : reduceOpenSpace(state.spaces, sessionSpaceKey);
        if (state.currentSessionId === currentSessionId) {
          const patch: Partial<State> = {};
          if (state.pendingSessionId !== null) patch.pendingSessionId = null;
          if (spaces !== state.spaces) patch.spaces = spaces;
          if (currentSessionId && state.pendingNewChatSpaceId !== null)
            patch.pendingNewChatSpaceId = null;
          return patch;
        }
        clearRetainedHistoryContext();
        const cache = new Map(state.sessionCache);
        if (state.currentSessionId)
          putSessionCache(cache, state.currentSessionId, snapshotSession(state), state, [
            currentSessionId
          ]);
        const restored = currentSessionId ? cache.get(currentSessionId) : undefined;
        const view = restored ? normalizeCachedSessionState(restored) : blankSessionView();
        const pendingMessages = pendingSteerMessages(state.pendingSteers, currentSessionId);
        const overlaid = overlayPendingSteers(view.messages, view.order, pendingMessages);
        let sessionView = reduceSessionSelected(state.sessionView, currentSessionId);
        if (currentSessionId && restored) {
          sessionView = reduceCachePreviewRestored(
            {
              ...view.sessionView,
              currentSessionId,
              historyVisit: sessionView.historyVisit
            },
            currentSessionId
          );
        }
        return {
          spaces,
          sessionView,
          currentSessionId: sessionView.currentSessionId,
          pendingSessionId: null,
          pendingNewChatSpaceId: currentSessionId ? null : state.pendingNewChatSpaceId,
          sessionCache: cache,
          ...pickSessionScoped(view),
          pendingApprovals: approvalsStillAsked(view.pendingApprovals, state.decisionReceipts),
          pendingConnections: connectionsStillAsked(
            view.pendingConnections,
            state.decisionReceipts
          ),
          sourceFocus: null,
          ...commitTranscript(state, { messages: overlaid.messages, order: overlaid.order }),
          turnWork: new Map(),
          turnWorkRequests: new Map(),
          turnUi: new Map(),
          activeActivityId: pendingMessages.length === 0 ? view.activeActivityId : null,
          inputTakenRunId: null,
          runStatusLine: null
        };
      });
    },
    beginNewChatDraft: (pendingNewChatSpaceId) =>
      set((state) => ({
        pendingNewChatSpaceId,
        pendingNewChatDraftId: state.pendingNewChatDraftId + 1
      })),
    addPendingSteer: (pendingSteer) => {
      let admitted = false;
      set((state) => {
        const pendingSteers = admitPendingSteer(state.pendingSteers, pendingSteer);
        if (pendingSteers === undefined) return {};
        admitted = true;
        return pendingSteers === state.pendingSteers ? {} : { pendingSteers };
      });
      return admitted;
    },
    removePendingSteer: (input) =>
      set((state) => {
        const pendingSteers = reducePendingSteerRemoved(state.pendingSteers, input);
        if (pendingSteers === state.pendingSteers) return {};
        if (!tryPersistPendingSteers(pendingSteers)) {
          console.warn("[arden] Could not update pending steer recovery storage");
        }
        return { pendingSteers };
      }),
    setHistory: (messages, page) =>
      set((state) => mergeHistoryWindow(state, messages, page, { kind: "replace" })),
    prependHistory: (messages, page) =>
      set((state) => mergeHistoryWindow(state, messages, page, { kind: "prepend" })),
    appendHistoryPage: (messages, page, activeActivityId) =>
      set((state) =>
        mergeHistoryWindow(state, messages, page, { kind: "append", activeActivityId })
      ),
    setHistoryLoading: (direction, loading) =>
      set((state) => ({
        sessionView: reduceHistoryPageLoading(state.sessionView, direction, loading)
      })),
    appendMessage: (message) => set((state) => appendVisibleMessage(state, message)),
    appendLocalMessage: (message) =>
      set((state) => ({
        ...appendVisibleMessage(state, message),
        localTranscript: withLocalRow(state.localTranscript, message)
      })),
    removeLocalMessage: (id) =>
      set((state) => {
        const localTranscript = withoutLocalRow(state.localTranscript, id);
        if (localTranscript === state.localTranscript) return {};
        if (!state.messages.has(id)) return { localTranscript };
        const messages = new Map(state.messages);
        messages.delete(id);
        return {
          ...commitTranscript(state, {
            messages,
            order: state.order.filter((rowId) => rowId !== id)
          }),
          localTranscript
        };
      }),
    clearLocalTranscript: () => set({ localTranscript: emptyLocalTranscript() }),
    hydrateTurnWork: (turnId, items, work, evict = []) =>
      set((state) => {
        const messages = new Map(state.messages);
        const inWindow = new Set(state.order);
        let evicted = false;
        for (const id of evict) {
          if (inWindow.has(id) || !messages.has(id)) continue;
          messages.delete(id);
          evicted = true;
        }
        for (const item of items) {
          const existing = messages.get(item.id);
          messages.set(
            item.id,
            existing === undefined ? item : mergePagedHistoryMessage(item, existing)
          );
        }
        const turnWork = new Map(state.turnWork);
        turnWork.set(turnId, work);
        const turnWorkRequests = new Map(state.turnWorkRequests);
        turnWorkRequests.delete(turnId);
        return {
          ...commitTranscript(state, {
            messages,
            ...(evicted ? {} : { changed: items.map((item) => item.id) })
          }),
          turnWork,
          turnWorkRequests
        };
      }),
    trimLiveWork: (turnId, keep) =>
      set((state) => {
        const work: Array<{ id: string; count: number }> = [];
        let reachedTurn = false;
        for (let index = state.order.length - 1; index >= 0; index -= 1) {
          const id = state.order[index];
          if (id === undefined) continue;
          const message = state.messages.get(id);
          if (message?.turnId !== turnId) {
            if (reachedTurn) break;
            continue;
          }
          reachedTurn = true;
          if (message.role === UI_ROLE.reasoning) {
            work.push({ id, count: 1 });
            continue;
          }
          if (message.role === UI_ROLE.activity)
            work.push({
              id,
              count: message.activity.items.filter(
                (item) => item.presentation !== "conversation" && item.presentation !== "status"
              ).length
            });
        }
        work.reverse();
        let excess = work.reduce((sum, row) => sum + row.count, 0) - keep;
        if (excess <= 0) return state;
        const dropped = new Set<string>();
        const messages = new Map(state.messages);
        for (const row of work) {
          if (excess <= 0) break;
          const message = messages.get(row.id);
          if (message === undefined) continue;
          if (message.role === UI_ROLE.activity) {
            const items = message.activity.items.filter((item) => {
              if (
                excess <= 0 ||
                item.presentation === "conversation" ||
                item.presentation === "status"
              )
                return true;
              excess -= 1;
              return false;
            });
            if (items.length > 0) {
              messages.set(row.id, { ...message, activity: { ...message.activity, items } });
              continue;
            }
          } else excess -= row.count;
          dropped.add(row.id);
          messages.delete(row.id);
        }
        const owner = messages.get(turnId);
        if (owner?.turn) {
          messages.set(turnId, {
            ...owner,
            turn: { ...owner.turn, hasWork: true, workBefore: undefined, hasEarlierWork: true }
          });
        }
        const turnWork = new Map(state.turnWork);
        turnWork.delete(turnId);
        const turnWorkRequests = new Map(state.turnWorkRequests);
        turnWorkRequests.delete(turnId);
        return {
          ...commitTranscript(state, {
            messages,
            order: state.order.filter((id) => !dropped.has(id))
          }),
          turnWork,
          turnWorkRequests
        };
      }),
    setTurnWorkRequest: (turnId, request) =>
      set((state) => {
        const turnWorkRequests = new Map(state.turnWorkRequests);
        turnWorkRequests.set(turnId, request);
        return { turnWorkRequests };
      }),
    setTurnUi: (phaseKey, patch) =>
      set((state) => {
        const turnUi = new Map(state.turnUi);
        const current = turnUi.get(phaseKey) ?? { open: false };
        turnUi.set(phaseKey, { ...current, ...patch });
        return { turnUi };
      }),
    insertMessageBefore: (message, beforeId) =>
      set((state) => {
        const messages = new Map(state.messages);
        messages.set(message.id, message);
        const changed = [message.id];
        if (state.messages.has(message.id)) return commitTranscript(state, { messages, changed });
        return commitTranscript(state, {
          messages,
          order: withIdBefore(state.order, message.id, beforeId),
          changed
        });
      }),
    mutateMessage: (id, patch) =>
      set((state) => {
        const existing = state.messages.get(id);
        if (!existing) return state;
        const messages = new Map(state.messages);
        messages.set(id, { ...existing, ...patch });
        // Spread the complete state here: Zustand's generic Object.assign merge
        // dominated CPU samples during text/tool bursts. Keep notifications synchronous.
        return { ...state, ...commitTranscript(state, { messages, changed: [id] }) };
      }, true),
    discardMessagesAndActivityItems: (messageIds, activityItemIds) =>
      set((state) => {
        const rows = withoutDiscarded(state.messages, state.order, messageIds, activityItemIds);
        if (rows === undefined) return state;
        return {
          ...commitTranscript(state, rows),
          activeActivityId:
            state.activeActivityId && rows.messages.has(state.activeActivityId)
              ? state.activeActivityId
              : null
        };
      }),
    upsertTodoList: (message, beforeId = null) =>
      set((state) => {
        const existing = state.messages.get(message.id);
        const messages = new Map(state.messages);
        messages.set(message.id, existing ? { ...existing, ...message } : message);
        const changed = [message.id];
        if (existing) return commitTranscript(state, { messages, changed });
        return commitTranscript(state, {
          messages,
          order: withIdBefore(state.order, message.id, beforeId),
          changed
        });
      }),
    truncateFrom: (id) =>
      set((state) => {
        const index = state.order.indexOf(id);
        if (index < 0) {
          console.warn("[arden] truncateFrom: id not found in order", { id, order: state.order });
          return state;
        }
        const order = state.order.slice(0, index);
        const messages = new Map<string, UiMessage>();
        for (const key of order) {
          const message = state.messages.get(key);
          if (message) messages.set(key, message);
        }
        const removed = new Set(state.order.slice(index));
        clearRetainedHistoryContext();
        return {
          ...commitTranscript(state, { messages, order }),
          sessionView: reduceTranscriptReverted(state.sessionView),
          localTranscript: {
            rows: new Map([...state.localTranscript.rows].filter(([rowId]) => !removed.has(rowId))),
            order: state.localTranscript.order.filter((rowId) => !removed.has(rowId)),
            itemPatches: state.localTranscript.itemPatches,
            openedTurns: state.localTranscript.openedTurns,
            hiddenAfter: id,
            hiddenIds: removed,
            replacementId: undefined
          }
        };
      }),
    setConnected: (connected) => set({ connected }),
    setError: (error) => set({ error }),
    setEditingId: (editingId) => set({ editingId }),
    setAgentChatPeek: (agentChatPeek) => set({ agentChatPeek }),
    setChildChatDraft: (childChatDraft) => {
      if (tryPersistChildChatDraft(childChatDraft)) set({ childChatDraft });
    },
    resetUsage: () =>
      set((state) => ({
        usage: { ...initialUsage, contextBudget: state.usage.contextBudget }
      })),
    accumulateUsage: (usage) =>
      set((state) => ({
        usage: {
          contextInputTokens: contextReading(
            usage.contextInputTokens,
            state.usage.contextInputTokens
          ),
          contextCachedTokens:
            usage.contextInputTokens == null ||
            usage.contextInputTokens === state.usage.contextInputTokens
              ? state.usage.contextCachedTokens
              : null,
          observedPromptTokens: state.usage.observedPromptTokens + usage.prompt,
          observedCompletionTokens: state.usage.observedCompletionTokens + usage.completion,
          observedCacheReadTokens: state.usage.observedCacheReadTokens + (usage.cache_read ?? 0),
          observedCacheWriteTokens: state.usage.observedCacheWriteTokens + (usage.cache_write ?? 0),
          totalTokens:
            state.usage.totalTokens +
            (usage.total ??
              usage.prompt + usage.completion + (usage.cache_read ?? 0) + (usage.cache_write ?? 0)),
          totalCost: state.usage.totalCost + (usage.exclusive_cost ?? usage.cost),
          messageCount: usage.messageCount ?? state.usage.messageCount,
          contextBudget: state.usage.contextBudget
        }
      })),
    updateLiveUsage: (usage) =>
      set((state) => ({
        usage:
          usage.scope === "tool"
            ? {
                ...state.usage,
                observedPromptTokens: state.usage.observedPromptTokens + usage.prompt,
                observedCompletionTokens: state.usage.observedCompletionTokens + usage.completion,
                observedCacheReadTokens:
                  state.usage.observedCacheReadTokens + (usage.cache_read ?? 0),
                observedCacheWriteTokens:
                  state.usage.observedCacheWriteTokens + (usage.cache_write ?? 0),
                totalTokens:
                  state.usage.totalTokens +
                  (usage.total ??
                    usage.prompt +
                      usage.completion +
                      (usage.cache_read ?? 0) +
                      (usage.cache_write ?? 0)),
                totalCost: state.usage.totalCost + (usage.cost ?? 0)
              }
            : {
                ...state.usage,
                contextInputTokens: contextReading(
                  usage.contextInputTokens,
                  state.usage.contextInputTokens
                ),
                contextCachedTokens:
                  usage.contextInputTokens == null
                    ? state.usage.contextCachedTokens
                    : (usage.cache_read ?? null),
                messageCount: usage.messageCount ?? state.usage.messageCount
              }
      })),
    hydrateUsageSnapshot: (usage) =>
      set((state) => ({
        usage: reduceUsageSnapshot(state.usage, usage)
      }))
  };
}
