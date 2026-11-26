import { mergePagedHistoryMessage } from "@/stores/history-window";
import type { StoreSet } from "@/stores/store-set";
import { UI_ROLE } from "@/stores/message-types";
import type { ActivityItem } from "@/stores/activity-types";
import type { Actions, State } from "@/stores/types";
import type { UiMessage } from "@/stores/message-types";
import { commitChanged, commitRebuilt, commitTranscript } from "@/stores/transcript-commit";
import { unknownWork } from "@/stores/turn-work";
import { withActivityClosedBy, withIdBefore, withoutDiscarded } from "@/stores/transcript-rows";
import { reduceTranscriptReverted } from "@/stores/session-view";
import { clearRetainedHistoryContext } from "@/stores/retained-history";
import { emptyLocalTranscript, withLocalRow, withoutLocalRow } from "@/stores/local-transcript";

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
  if (existing) return commitChanged(state, messages, changed);
  return {
    ...commitTranscript(state, { messages, order: [...state.order, message.id], changed }),
    ...(closed ? { activeActivityId: null } : {})
  };
}

const CHATTER_PRESENTATIONS: ReadonlySet<ActivityItem["presentation"]> = new Set([
  "conversation",
  "status"
]);

function isChatterItem(item: ActivityItem): boolean {
  return CHATTER_PRESENTATIONS.has(item.presentation);
}

type TranscriptActions = Pick<
  Actions,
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
>;

export function createTranscriptActions(set: StoreSet): TranscriptActions {
  return {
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
            order: state.order.filter((rowId) => rowId !== id),
            changed: null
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
            order: null,
            changed: evicted ? null : items.map((item) => item.id)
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
              count: message.activity.items.filter((item) => !isChatterItem(item)).length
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
              if (excess <= 0 || isChatterItem(item)) return true;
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
            turn: unknownWork(owner.turn)
          });
        }
        const turnWork = new Map(state.turnWork);
        turnWork.delete(turnId);
        const turnWorkRequests = new Map(state.turnWorkRequests);
        turnWorkRequests.delete(turnId);
        return {
          ...commitTranscript(state, {
            messages,
            order: state.order.filter((id) => !dropped.has(id)),
            changed: null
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
        if (state.messages.has(message.id)) return commitChanged(state, messages, changed);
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
        return { ...state, ...commitChanged(state, messages, [id]) };
      }, true),
    discardMessagesAndActivityItems: (messageIds, activityItemIds) =>
      set((state) => {
        const rows = withoutDiscarded(state.messages, state.order, messageIds, activityItemIds);
        if (rows === undefined) return state;
        return {
          ...commitTranscript(state, { ...rows, changed: null }),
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
        if (existing) return commitChanged(state, messages, changed);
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
          ...commitRebuilt(state, messages, order),
          sessionView: reduceTranscriptReverted(state.sessionView),
          localTranscript: {
            rows: new Map([...state.localTranscript.rows].filter(([rowId]) => !removed.has(rowId))),
            order: state.localTranscript.order.filter((rowId) => !removed.has(rowId)),
            itemPatches: state.localTranscript.itemPatches,
            openedTurns: state.localTranscript.openedTurns,
            hiddenAfter: id,
            hiddenIds: removed,
            replacementId: null
          }
        };
      })
  };
}
