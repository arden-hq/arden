import type { Space } from "@arden-hq/protocol/spaces";

import type { SessionListItem } from "@/api/types";
import type { State } from "@/stores/types";
import { selectSettledSession } from "@/stores/session-sets";

function selectComposerSpaceId(state: State): string | null {
  if (state.currentSessionId === null) return state.pendingNewChatSpaceId ?? null;
  return selectSettledSession(state)?.space_id ?? null;
}

function isNewSpace(space: Space, sessions: readonly SessionListItem[]): boolean {
  return (
    (space.instructions ?? "").trim() === "" &&
    !sessions.some((session) => session.space_id === space.space_id && session.message_count > 0)
  );
}

export function selectComposerPlaceholder(state: State): string {
  const spaceId = selectComposerSpaceId(state);
  const space = spaceId ? state.spaces.recordsById[spaceId] : undefined;
  if (!space) return "Message Arden";
  const newSpace = isNewSpace(space, state.sessions);
  return newSpace ? "What is this Space for?" : "Message Arden";
}

export function selectChatEmpty(state: State): boolean {
  const ready =
    state.currentSessionId === null ||
    state.sessionView.historyLoadedFor === state.currentSessionId;
  return ready && state.order.length === 0 && !state.running;
}
