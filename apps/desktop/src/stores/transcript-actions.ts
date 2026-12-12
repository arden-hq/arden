import type { MessageReaction } from "@arden-hq/protocol/chat";
import { mergePagedHistoryMessage } from "@/stores/history-window";
import {
  applyLiveTranscriptEvents,
  endTurnInMessages,
  withActivityClosedBy
} from "@/stores/live-transcript";
import { emptyLocalTranscript, withLocalRow, withoutLocalRow } from "@/stores/local-transcript";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import { reactedRows } from "@/stores/reaction-holder";
import { reduceTranscriptReverted } from "@/stores/session-view";
import { commitChanged, commitRebuilt, commitTranscript } from "@/stores/transcript-commit";
import { unknownWork } from "@/stores/turn-work";
import type { Actions, State, StoreSet } from "@/stores/types";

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
  return existing
    ? commitChanged(state, messages, changed)
    : {
        ...commitTranscript(state, { messages, order: [...state.order, message.id], changed }),
        ...(closed ? { activeActivityId: null } : {})
      };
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
  | "applyTranscriptEvents"
  | "endTurn"
  | "truncateFrom"
  | "setMessageReactions"
>;

export function reduceAppendLocalMessage(state: State, message: UiMessage): Partial<State> {
  return {
    ...appendVisibleMessage(state, message),
    localTranscript: withLocalRow(state.localTranscript, message)
  };
}

export function reduceTruncateFrom(state: State, id: string): Partial<State> {
  const index = state.order.indexOf(id);
  if (index < 0) return {};
  const order = state.order.slice(0, index);
  const messages = new Map<string, UiMessage>();
  for (const key of order) {
    const message = state.messages.get(key);
    if (message) messages.set(key, message);
  }
  const removed = new Set(state.order.slice(index));
  return {
    ...commitRebuilt(state, messages, order),
    sessionView: reduceTranscriptReverted(state.sessionView),
    localTranscript: {
      ...state.localTranscript,
      rows: new Map([...state.localTranscript.rows].filter(([rowId]) => !removed.has(rowId))),
      order: state.localTranscript.order.filter((rowId) => !removed.has(rowId)),
      hiddenAfter: id,
      hiddenIds: removed,
      replacementId: null
    }
  };
}

function reduceMessageReactions(
  state: State,
  sessionId: string,
  ownerId: string,
  reactions: ReadonlyArray<MessageReaction>
): Partial<State> {
  if (state.currentSessionId !== sessionId) return {};
  const updated = reactedRows(state, ownerId, reactions);
  if (updated.length === 0) return {};
  const messages = new Map(state.messages);
  for (const row of updated) messages.set(row.id, row);
  return commitChanged(
    state,
    messages,
    updated.map((row) => row.id)
  );
}

export function createTranscriptActions(set: StoreSet): TranscriptActions {
  return {
    appendMessage: (message) => set((state) => appendVisibleMessage(state, message)),
    appendLocalMessage: (message) => set((state) => reduceAppendLocalMessage(state, message)),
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
        for (const id of evict) if (!inWindow.has(id) && messages.delete(id)) evicted = true;
        for (const item of items) {
          const existing = messages.get(item.id);
          messages.set(
            item.id,
            existing === undefined ? item : mergePagedHistoryMessage(existing, item)
          );
        }
        const turnWork = new Map(state.turnWork).set(turnId, work);
        const turnWorkRequests = new Map(state.turnWorkRequests);
        turnWorkRequests.delete(turnId);
        return {
          ...commitTranscript(state, {
            messages,
            order: null,
            changed: evicted ? null : items.map((i) => i.id)
          }),
          turnWork,
          turnWorkRequests
        };
      }),
    trimLiveWork: (turnId, keep) =>
      set((state) => {
        const isChatter = (p: string | null) => p === "conversation" || p === "status";
        const work: Array<{ id: string; count: number }> = [];
        for (let i = state.order.length - 1; i >= 0; i -= 1) {
          const message = state.messages.get(state.order[i] ?? "");
          if (message?.turnId !== turnId) {
            if (work.length > 0) break;
            continue;
          }
          if (message.role === UI_ROLE.reasoning) work.push({ id: message.id, count: 1 });
          else if (message.role === UI_ROLE.activity)
            work.push({
              id: message.id,
              count: message.activity.items.filter((item) => !isChatter(item.presentation)).length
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
          if (!message) continue;
          if (message.role === UI_ROLE.activity) {
            const items = message.activity.items.filter((item) => {
              if (excess <= 0 || isChatter(item.presentation)) return true;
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
        if (owner?.turn) messages.set(turnId, { ...owner, turn: unknownWork(owner.turn) });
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
      set((state) => ({ turnWorkRequests: new Map(state.turnWorkRequests).set(turnId, request) })),
    setTurnUi: (phaseKey, patch) =>
      set((state) => ({
        turnUi: new Map(state.turnUi).set(phaseKey, {
          ...(state.turnUi.get(phaseKey) ?? { open: false }),
          ...patch
        })
      })),
    applyTranscriptEvents: (events, replacesAnswer = false) =>
      set((state) => {
        const initial = {
          messages: state.messages,
          order: state.order,
          activeActivityId: state.activeActivityId,
          activityItemIndex: state.activityItemIndex,
          currentTurnId: state.currentTurnId,
          currentRunId: state.currentRunId,
          ...state.transcriptProjection
        };
        const step = applyLiveTranscriptEvents(initial, events, { replacesAnswer });
        const live = step.state;
        const runChanged =
          live.currentRunId !== state.currentRunId || live.currentTurnId !== state.currentTurnId;
        const transcriptProjection = {
          pendingResultPatches: live.pendingResultPatches,
          pendingToolCalls: live.pendingToolCalls,
          reasoningMessageIds: live.reasoningMessageIds,
          activeAssistantMessageId: live.activeAssistantMessageId
        };
        if (
          step.changed.length === 0 &&
          !step.orderChanged &&
          live.activeActivityId === state.activeActivityId &&
          !runChanged
        )
          return { transcriptProjection };
        return {
          ...commitTranscript(state, {
            messages: live.messages,
            order: step.orderChanged ? live.order : null,
            changed: step.orderChanged ? null : step.changed
          }),
          activeActivityId: live.activeActivityId,
          transcriptProjection
        };
      }),
    endTurn: (endedAt, turnId) =>
      set((state) => {
        const settled = endTurnInMessages(state.messages, state.order, { endedAt, turnId });
        return settled === null ? state : commitChanged(state, settled.messages, settled.changed);
      }),
    truncateFrom: (id) => set((state) => reduceTruncateFrom(state, id)),
    setMessageReactions: (sessionId, ownerId, reactions) =>
      set((state) => reduceMessageReactions(state, sessionId, ownerId, reactions))
  };
}
