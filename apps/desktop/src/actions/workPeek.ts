import { getState } from "@/stores";
import { loadTurnWork } from "@/actions/turnWork";
import { closeTaskPeek } from "@/stores/tasks";
import { selectTurnWork } from "@/stores/turn-work";
import { selectTurnSteps } from "@/stores/work-peek";

export function openWorkPeek({
  sessionId,
  turnId
}: {
  readonly sessionId: string;
  readonly turnId: string;
}): void {
  const state = getState();
  // One right-hand peek at a time; the other two open actions close this one the same way.
  state.setAgentChatPeek(null);
  closeTaskPeek();
  state.setWorkPeek({ sessionId, turnId });
  // A finished turn's work is not in the store until it is paged in; a live turn's is.
  // `loadTurnWork` reads the current chat only, and it skips a turn it already holds or is loading.
  const missing =
    selectTurnWork(state, turnId).page === undefined && selectTurnSteps(state, turnId).length === 0;
  // A running turn is not stored yet (the route answers 404); its steps arrive live.
  const running = state.currentTurnId === turnId;
  if (missing && !running && state.currentSessionId === sessionId) void loadTurnWork(turnId);
}

export function closeWorkPeek(): void {
  getState().setWorkPeek(null);
}

export function toggleWorkPeek(input: {
  readonly sessionId: string;
  readonly turnId: string;
}): void {
  const open = getState().workPeek;
  if (open?.sessionId === input.sessionId && open.turnId === input.turnId) closeWorkPeek();
  else openWorkPeek(input);
}
