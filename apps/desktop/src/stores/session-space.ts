import type { State } from "@/stores/types";
import { selectViewedSessionId, sessionById } from "@/stores/session-sets";
import { isAtSpaceHome } from "@/domain/chat/sessionPresentation";

export function selectSessionSpaceKey(
  state: Pick<State, "sessions" | "backgroundAgents">,
  sessionId: string | null
): string | null | undefined {
  if (sessionId === null) return undefined;
  const session = sessionById(state.sessions, sessionId);
  if (session) return session.space_id ?? null;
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
    currentSession: sessionById(state.sessions, currentSessionId),
    conversationSessionId
  });
}

export function selectOnlySpace(state: Pick<State, "spaces">): boolean {
  return state.spaces.overview?.spaces.length === 1;
}

export function selectSpaceWritable(state: Pick<State, "spaces">, spaceKey: string): boolean {
  return state.spaces.detailPhaseByKey[spaceKey] !== "error";
}
