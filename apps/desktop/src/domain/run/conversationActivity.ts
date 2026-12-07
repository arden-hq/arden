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
import { BACKGROUND_AGENT_STATUS, type BackgroundAgent } from "@/stores/activity-types";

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

export type ConversationLiveSubject =
  | { readonly kind: "idle" }
  | {
      readonly kind: "own";
      readonly runId: string;
      readonly purpose: string | null;
      readonly hasSnapshot: boolean;
      readonly activeTools: boolean;
      readonly delegated: ReturnType<typeof delegatedWorkState>;
    }
  | {
      readonly kind: "delegated";
      readonly childSessionId: string;
      readonly runId: string | null;
      readonly purpose: string | null;
      readonly hasSnapshot: boolean;
      readonly fallbackPurpose: string | null;
      readonly delegated: NonNullable<ReturnType<typeof delegatedWorkState>>;
    };

function pickDelegatedAgent(
  agents: readonly BackgroundAgent[],
  delegated: NonNullable<ReturnType<typeof delegatedWorkState>>
): BackgroundAgent | undefined {
  if (delegated === "waiting") {
    return agents.find((agent) => agent.status === BACKGROUND_AGENT_STATUS.waiting);
  }
  const active = agents.filter((agent) => agent.status === BACKGROUND_AGENT_STATUS.running);
  if (active.length === 0) return agents[0];
  const parentSessions = new Set(active.map((agent) => agent.sessionId));
  const leaves = active.filter(
    (agent) => agent.childSessionId === null || !parentSessions.has(agent.childSessionId)
  );
  const pool = leaves.length > 0 ? leaves : active;
  const hasPurpose = (agent: BackgroundAgent): boolean =>
    agent.currentActivity?.run_id === agent.activeRunId && Boolean(agent.currentActivity?.purpose);
  return pool.find(hasPurpose) ?? pool.find((agent) => agent.activeRunId !== undefined) ?? pool[0];
}

export function conversationActivity({
  state,
  sessionId,
  runId
}: {
  readonly state: ConversationActivityState;
  readonly sessionId: string | null;
  readonly runId: string | null;
}): ConversationLiveSubject {
  if (sessionId === null) return { kind: "idle" };
  const own = sessionActivity(state, sessionId, runId);
  const ownWorking = (own?.active_tool_call_ids?.length ?? 0) > 0;
  const ownCaptionedTool = (own?.operations ?? []).some((op) => op.text !== null);
  const rows = selectAgentActivityRows(state);
  const agents = agentsWorkingFor(rows, sessionId, "nearest");
  const delegated = delegatedWorkState({ rows, sessionId });
  if (runId !== null && (delegated === undefined ? ownWorking : ownCaptionedTool)) {
    return {
      kind: "own",
      runId,
      purpose: own?.purpose ?? null,
      hasSnapshot: own !== undefined,
      activeTools: true,
      delegated
    };
  }
  if (delegated !== undefined) {
    const child = pickDelegatedAgent(agents, delegated);
    if (child !== undefined) {
      const hasChildSnapshot = child.currentActivity?.run_id === child.activeRunId;
      const childPurpose = hasChildSnapshot ? (child.currentActivity?.purpose ?? null) : null;
      return {
        kind: "delegated",
        childSessionId: child.childSessionId ?? child.taskId,
        runId: child.activeRunId ?? null,
        purpose: childPurpose,
        hasSnapshot: hasChildSnapshot,
        fallbackPurpose: own?.purpose ?? null,
        delegated
      };
    }
  }
  if (runId !== null) {
    return {
      kind: "own",
      runId,
      purpose: own?.purpose ?? null,
      hasSnapshot: own !== undefined,
      activeTools: false,
      delegated: undefined
    };
  }
  return { kind: "idle" };
}
