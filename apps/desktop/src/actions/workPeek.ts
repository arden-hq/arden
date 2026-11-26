import { getState } from "@/stores";
import { loadTurnWork, retryTurnWork } from "@/actions/turnWork";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";
import { closeTaskPeek } from "@/stores/tasks";
import { selectTurnWork } from "@/stores/turn-work";
import { selectPeekTurnIds, selectRunSteps } from "@/stores/work-peek";
import type { WorkPeekState } from "@/stores/peek-types";

function closeOtherRightHandPeeks(): void {
  getState().setAgentChatPeek(null);
  closeTaskPeek();
}

export function openWorkPeek(peek: WorkPeekState): void {
  closeOtherRightHandPeeks();
  const state = getState();
  state.setWorkPeek(peek);
  const peekIsOnCurrentChat = state.currentSessionId === peek.sessionId;
  if (!peekIsOnCurrentChat) return;
  for (const id of selectPeekTurnIds(state, peek)) {
    const runningAndNotStoredYet = id === state.currentTurnId;
    if (runningAndNotStoredYet) continue;
    const inStore = selectTurnWork(state, id).page !== null || selectRunSteps(state, id).length > 0;
    const openedFromThisRun = id === peek.turnId;
    const worked = hasVisibleTurnWork({ turn: state.messages.get(id)?.turn ?? null });
    if (!inStore && (openedFromThisRun || worked)) void loadTurnWork(id);
  }
}

export function retryWorkPeek(): void {
  const state = getState();
  const peek = state.workPeek;
  if (peek === null) return;
  for (const id of selectPeekTurnIds(state, peek)) void retryTurnWork(id);
}

export function closeWorkPeek(): void {
  getState().setWorkPeek(null);
}

export function toggleWorkPeek(input: {
  readonly sessionId: string;
  readonly turnId: string;
}): void {
  const state = getState();
  const open = state.workPeek;
  const same =
    open?.sessionId === input.sessionId &&
    open.replyId === null &&
    selectPeekTurnIds(state, open).includes(input.turnId);
  if (same) closeWorkPeek();
  else openWorkPeek({ ...input, replyId: null });
}
