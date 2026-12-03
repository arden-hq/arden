import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { SPACE_INSTRUCTIONS, type SpaceInstructions } from "@arden-hq/protocol/spaces";
import type { Space } from "@arden-hq/protocol/spaces";

import type { SessionListItem } from "@/api/types";
import type { State } from "@/stores/types";
import { selectSettledSession } from "@/stores/session-sets";

function selectComposerSpaceId(state: State): string | null {
  if (state.currentSessionId === null) return state.pendingNewChatSpaceId ?? null;
  const settled = selectSettledSession(state);
  return settled === undefined ? null : spaceIdOf(settled.space);
}

const spaceInstructionsText = (instructions: SpaceInstructions): string =>
  instructions.kind === SPACE_INSTRUCTIONS.manual ||
  instructions.kind === SPACE_INSTRUCTIONS.generated
    ? instructions.text
    : "";

function isNewSpace(space: Space, sessions: readonly SessionListItem[]): boolean {
  return (
    spaceInstructionsText(space.instructions).trim() === "" &&
    !sessions.some(
      (session) => spaceIdOf(session.space) === space.space_id && session.message_count > 0
    )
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

export function selectChatStageCentered(state: State): boolean | null {
  if (state.currentSessionId === null) return state.order.length === 0 && !state.running;
  if (state.sessionView.historyLoadedFor !== state.currentSessionId) return null;
  return state.order.length === 0 && !state.running;
}
