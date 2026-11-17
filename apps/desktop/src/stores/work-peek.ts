import { isAgent } from "@/domain/activity/agent";
import { isPeekStep } from "@/domain/work/workPeek";
import { toolDisplay } from "@/domain/tool-display";
import { activityItemsOf } from "@/stores/activity-item";
import { selectTurnWork } from "@/stores/turn-work";
import type { ActivityItem, State } from "@/stores/types";

// Callers wrap these in `useShallow`: each call returns a new array of stable items.

/** Every row of one turn, in transcript order. A finished turn's work lives in `messages`
 *  outside `order` (it is paged in on demand), so its page ids come first and the rows
 *  still in the window follow. `order`, not Map insertion order, is the transcript order. */
function turnItems(state: State, turnId: string): ActivityItem[] {
  const paged = selectTurnWork(state, turnId).page?.ids ?? [];
  const windowed = state.order.filter((id) => state.messages.get(id)?.turnId === turnId);
  return [...new Set([...paged, ...windowed])].flatMap((id) => {
    const message = state.messages.get(id);
    return message?.turnId === turnId ? activityItemsOf(message) : [];
  });
}

export function selectTurnSteps(state: State, turnId: string): readonly ActivityItem[] {
  return turnItems(state, turnId).filter((item) => isPeekStep(item, toolDisplay));
}

export function selectTurnSpawnedChildIds(state: State, turnId: string): readonly string[] {
  return [
    ...new Set(
      turnItems(state, turnId).flatMap((item) =>
        isAgent(item) && item.childAgent?.childSessionId !== undefined
          ? [item.childAgent.childSessionId]
          : []
      )
    )
  ];
}

/** The turn the chat's newest row belongs to. */
export function selectLatestTurnId(state: State): string | null {
  for (let index = state.order.length - 1; index >= 0; index -= 1) {
    const id = state.order[index];
    const turnId = id === undefined ? undefined : state.messages.get(id)?.turnId;
    if (turnId !== undefined) return turnId;
  }
  return null;
}

export function selectIsLatestTurn(state: State, turnId: string): boolean {
  return selectLatestTurnId(state) === turnId;
}
