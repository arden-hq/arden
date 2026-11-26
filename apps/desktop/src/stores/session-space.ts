import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { conversationSessionIdOf } from "@/api/spaces";
import type { SpaceKind } from "@arden-hq/protocol/spaces";
import type { State } from "@/stores/types";
import { selectViewedSessionId, sessionById } from "@/stores/session-sets";
import { isAtSpaceHome } from "@/domain/chat/sessionPresentation";
import { SPACE_KIND } from "@/lib/protocolValues/spaces";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function selectSessionSpaceKey(
  state: Pick<State, "sessions" | "backgroundAgents">,
  sessionId: string | null
): string | null | undefined {
  if (sessionId === null) return undefined;
  const session = sessionById(state.sessions, sessionId);
  if (session) return spaceIdOf(session.space);
  return Object.values(state.backgroundAgents.rows).find(
    (agent) => agent.childSessionId === sessionId
  )?.spaceId;
}

export function selectAtSpaceHome(
  state: Pick<State, "sessions" | "currentSessionId" | "pendingSessionId">,
  spaceKey: string,
  conversationSessionId: string | null | undefined
): boolean {
  const currentSessionId = selectViewedSessionId(state);
  return isAtSpaceHome({
    spaceKey,
    currentSessionId,
    currentSession: sessionById(state.sessions, currentSessionId) ?? null,
    conversationSessionId: conversationSessionId ?? null
  });
}

export function selectMainSpaceId(state: Pick<State, "spaces">): string | null {
  const { recordOrder, recordsById } = state.spaces;
  return recordOrder.find((spaceId) => recordsById[spaceId]?.kind === SPACE_KIND.main) ?? null;
}

export function selectAtMainChat(
  state: Pick<State, "spaces" | "sessions" | "currentSessionId" | "pendingSessionId">
): boolean {
  const mainId = selectMainSpaceId(state);
  return (
    mainId !== null &&
    selectAtSpaceHome(state, mainId, conversationSessionIdOf(state.spaces.detailByKey[mainId]))
  );
}

export function selectSpaceKind(state: Pick<State, "spaces">, spaceKey: string): SpaceKind {
  return state.spaces.recordsById[spaceKey]?.kind ?? "ordinary";
}

export function selectSpaceWritable(state: Pick<State, "spaces">, spaceKey: string): boolean {
  return state.spaces.detailPhaseByKey[spaceKey] !== LOAD_PHASE.error;
}
