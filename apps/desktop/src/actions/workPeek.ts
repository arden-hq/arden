import { getState } from "@/stores";
import { loadTurnWork, retryTurnWork } from "@/actions/turnWork";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";
import { closeTaskPeek } from "@/stores/tasks";
import { selectTurnWork } from "@/stores/turn-work";
import { selectPeekTurnIds, selectRunSteps } from "@/stores/work-peek";
import type { WorkPeekState } from "@/stores/types";

export function openWorkPeek({ sessionId, turnId, whole = false }: WorkPeekState): void {
  const state = getState();
  // One right-hand peek at a time; the other two open actions close this one the same way.
  state.setAgentChatPeek(null);
  closeTaskPeek();
  state.setWorkPeek({ sessionId, turnId, whole });
  // `loadTurnWork` reads the current chat only, and it skips a run it already holds or is loading.
  if (state.currentSessionId !== sessionId) return;
  for (const id of selectPeekTurnIds(state, turnId, whole)) {
    // A running run is not stored yet (the route answers 404); its steps arrive live.
    if (id === state.currentTurnId) continue;
    // A finished run's work is not in the store until it is paged in; a live run's is.
    const held =
      selectTurnWork(state, id).page !== undefined || selectRunSteps(state, id).length > 0;
    // The run that was asked for is always read. Another run is read only when it worked.
    const wanted = id === turnId || hasVisibleTurnWork({ turn: state.messages.get(id)?.turn });
    if (!held && wanted) void loadTurnWork(id);
  }
}

/** Reads again every run of the open peek whose stored steps failed to load. */
export function retryWorkPeek(): void {
  const state = getState();
  const peek = state.workPeek;
  if (peek === null) return;
  for (const id of selectPeekTurnIds(state, peek.turnId, peek.whole)) void retryTurnWork(id);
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
    open.whole === true &&
    selectPeekTurnIds(state, open.turnId, true).includes(input.turnId);
  if (same) closeWorkPeek();
  else openWorkPeek({ ...input, whole: true });
}
