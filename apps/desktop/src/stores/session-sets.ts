import { SESSION_PARENT } from "@arden-hq/protocol/sessions";
import type { SessionListItem } from "@/api/types";
import type { State } from "@/stores/types";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import { isAgentSession } from "@/domain/chat/sessionPresentation";
import { isSystemRun } from "@arden-hq/protocol/views";
import { delegatedWorkState, selectAgentActivityRows } from "./background-agent-domain";
import { DELEGATED_WORK_STATE } from "@/stores/background-agent-domain";
import { selectIsSessionRunning } from "@/stores/run-lifecycle";

export function sessionById<Row extends { readonly session_id: string }>(
  sessions: readonly Row[],
  sessionId: string | null | undefined
): Row | undefined {
  return sessionId == null ? undefined : sessions.find((row) => row.session_id === sessionId);
}

export function sessionByRef(
  sessions: readonly SessionListItem[],
  ref: string | null | undefined
): SessionListItem | undefined {
  return ref == null ? undefined : sessions.find((row) => row.public_ref === ref);
}

export function selectViewedSessionId(
  state: Pick<State, "pendingSessionId" | "currentSessionId">
): string | null {
  return state.pendingSessionId ?? state.currentSessionId;
}

export function selectSettledSession(
  state: Pick<State, "sessions" | "currentSessionId">
): SessionListItem | undefined {
  return sessionById(state.sessions, state.currentSessionId);
}

function memoizedIdSet<A extends readonly unknown[]>(
  compute: (...inputs: A) => ReadonlySet<string>
): (...inputs: A) => ReadonlySet<string> {
  let last: { readonly inputs: A; readonly ids: ReadonlySet<string> } | undefined;
  return (...inputs) => {
    if (last && inputs.every((input, index) => Object.is(input, last?.inputs[index])))
      return last.ids;
    const next = compute(...inputs);
    const ids = last && sameIds(last.ids, next) ? last.ids : next;
    last = { inputs, ids };
    return ids;
  };
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

const unreadIds = memoizedIdSet(
  (sessions: State["sessions"], openSessionId: string | null) =>
    new Set(
      sessions
        .filter((row) => row.has_unread && row.session_id !== openSessionId)
        .map((row) => row.session_id)
    )
);

export function selectUnreadSessionIds(state: State): ReadonlySet<string> {
  return unreadIds(state.sessions, selectViewedSessionId(state));
}

const workingIds = memoizedIdSet(
  (
    active: ReadonlySet<string>,
    currentSessionId: string | null,
    currentRunning: boolean,
    agents: State["backgroundAgents"]["rows"]
  ) => {
    const ids = new Set<string>();
    for (const id of active) {
      if (id !== currentSessionId) ids.add(id);
    }
    if (currentSessionId !== null && currentRunning) ids.add(currentSessionId);
    for (const agent of Object.values(agents)) {
      if (isActiveAgentStatus(agent.status)) ids.add(agent.childSessionId);
      else ids.delete(agent.childSessionId);
    }
    return ids;
  }
);

export function selectWorkingSessionIds(state: State): ReadonlySet<string> {
  return workingIds(
    state.activeRunSessionIds,
    state.currentSessionId,
    selectIsSessionRunning(state, state.currentSessionId),
    selectAgentActivityRows(state)
  );
}

const workingChatIds = memoizedIdSet(
  (
    working: ReadonlySet<string>,
    sessions: State["sessions"],
    agents: State["backgroundAgents"]["rows"]
  ) => {
    const roster = Object.values(agents);
    const childIds = new Set(roster.map((agent) => agent.childSessionId));
    const byId = new Map(sessions.map((row) => [row.session_id, row]));
    const seeds = new Set([...working].filter((id) => !childIds.has(id)));
    for (const sessionId of new Set(roster.map((agent) => agent.sessionId))) {
      const status = delegatedWorkState({ rows: agents, sessionId });
      if (status === DELEGATED_WORK_STATE.running || status === DELEGATED_WORK_STATE.stopping)
        seeds.add(sessionId);
    }
    const ids = new Set<string>();
    for (const id of seeds) {
      const path = new Set([id]);
      let row = byId.get(id);
      while (
        row &&
        isAgentSession(row) &&
        !isSystemRun(row.presentation) &&
        row.parent.kind === SESSION_PARENT.agent &&
        !path.has(row.parent.session_id)
      ) {
        path.add(row.parent.session_id);
        row = byId.get(row.parent.session_id);
      }
      if (row !== undefined && isSystemRun(row.presentation)) continue;
      for (const ancestor of path) ids.add(ancestor);
    }
    return ids;
  }
);

export function selectWorkingChatIds(state: State): ReadonlySet<string> {
  return workingChatIds(
    selectWorkingSessionIds(state),
    state.sessions,
    selectAgentActivityRows(state)
  );
}
