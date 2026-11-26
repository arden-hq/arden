import { activeRunId } from "@arden-hq/protocol/sessions";
import { runActivityOf } from "@/stores/background-agent-domain";
import type { State } from "@/stores/types";
import { sessionById } from "@/stores/session-sets";
import {
  agentsWorkingFor,
  delegatedWorkState,
  selectAgentActivityRows
} from "@/stores/background-agent-domain";
import type { RunActivity } from "@arden-hq/protocol/chat";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";

export type ConversationActivityState = Pick<
  State,
  | "sessions"
  | "backgroundAgents"
  | "running"
  | "currentSessionId"
  | "currentRunId"
  | "acceptedRunObservation"
>;

function sessionActivity(
  state: ConversationActivityState,
  sessionId: string | null,
  runId: string | null
): RunActivity | undefined {
  if (sessionId === null || runId === null) return undefined;
  const own = sessionById(state.sessions, sessionId);
  if (own !== undefined && activeRunId(own.run) === runId) {
    const activity = runActivityOf(own.current_activity);
    if (activity?.run_id === runId) return activity;
  }
  const child = Object.values(selectAgentActivityRows(state)).find(
    (agent) => agent.childSessionId === sessionId
  );
  return child?.status === BACKGROUND_AGENT_STATUS.running &&
    child.activeRunId === runId &&
    child.currentActivity?.run_id === runId
    ? child.currentActivity
    : undefined;
}

export function conversationActivity({
  state,
  sessionId,
  runId
}: {
  readonly state: ConversationActivityState;
  readonly sessionId: string | null;
  readonly runId: string | null;
}): {
  readonly purpose: string | null;
  readonly remainingWork: boolean;
  readonly delegatedRunId: string | null;
  readonly delegated: ReturnType<typeof delegatedWorkState>;
} {
  const own = sessionActivity(state, sessionId, runId);
  if (sessionId === null)
    return {
      purpose: null,
      delegatedRunId: null,
      remainingWork: false,
      delegated: undefined
    };
  const rows = selectAgentActivityRows(state);
  const agents = agentsWorkingFor(rows, sessionId, "nearest");
  const active = agents.filter((agent) => agent.status === BACKGROUND_AGENT_STATUS.running);
  const child =
    active.find(
      (agent) =>
        agent.currentActivity?.run_id === agent.activeRunId && agent.currentActivity?.purpose
    ) ?? active.find((agent) => agent.activeRunId !== undefined);
  const childPurpose =
    child?.currentActivity?.run_id === child?.activeRunId
      ? (child?.currentActivity?.purpose ?? null)
      : null;
  return {
    purpose: own?.purpose ?? childPurpose,
    delegatedRunId: runId === null && child?.activeRunId ? child.activeRunId : null,
    remainingWork: (own?.active_tool_call_ids?.length ?? 0) > 0 || agents.length > 0,
    delegated:
      (own?.active_tool_call_ids?.length ?? 0) > 0
        ? undefined
        : delegatedWorkState({ rows, sessionId })
  };
}
