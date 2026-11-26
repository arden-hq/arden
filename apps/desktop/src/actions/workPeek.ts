import { getState } from "@/stores";
import { loadTurnWork, retryTurnWork } from "@/actions/turnWork";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";
import { closeTaskPeek } from "@/stores/tasks";
import { selectTurnWork } from "@/stores/turn-work";
import { selectPeekTurnIds, selectRunSteps } from "@/stores/work-peek";
import type { WorkPeekState } from "@/stores/peek-types";

export function openWorkPeek(peek: WorkPeekState): void {
  const state = getState();
  // One right-hand peek at a time; the other two open actions close this one the same way.
  state.setAgentChatPeek(null);
  closeTaskPeek();
  state.setWorkPeek(peek);
  // `loadTurnWork` reads the current chat only, and it skips a run it already holds or is loading.
  if (state.currentSessionId !== peek.sessionId) return;
  for (const id of selectPeekTurnIds(state, peek)) {
    // A running run is not stored yet (the route answers 404); its steps arrive live.
    if (id === state.currentTurnId) continue;
    // A finished run's work is not in the store until it is paged in; a live run's is.
    const held = selectTurnWork(state, id).page !== null || selectRunSteps(state, id).length > 0;
    // The run the peek was opened in is always read. Another run is read only when it worked.
    const wanted =
      id === peek.turnId || hasVisibleTurnWork({ turn: state.messages.get(id)?.turn ?? null });
    if (!held && wanted) void loadTurnWork(id);
  }
}

/** Reads again every run of the open peek whose stored steps failed to load. */
export function retryWorkPeek(): void {
  const state = getState();
  const peek = state.workPeek;
  if (peek === null) return;
  for (const id of selectPeekTurnIds(state, peek)) void retryTurnWork(id);
}

export function closeWorkPeek(): void {
  getState().setWorkPeek(null);
}

/** The live line's click: opens the peek on the whole request, or closes it when it already
 *  shows that request (a request can be several runs on, so the turn ids need not match). */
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
