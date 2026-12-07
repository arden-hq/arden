import type { AutomationEvent } from "@arden-hq/protocol";
import type { RunActivity } from "@arden-hq/protocol/chat";
import {
  ACTIVITY_TEXT,
  SESSION_ACTIVITY,
  SESSION_PARENT,
  SESSION_PARENT_STEP,
  SESSION_RUN,
  activeRunId,
  nameText,
  runIsActive,
  spaceIdOf,
  type ActivityText,
  type SessionActivity,
  type SessionRun
} from "@arden-hq/protocol/sessions";
import { isSystemRun } from "@arden-hq/protocol/views";
import type { SessionListItem } from "@/api/types";
import { isAgentSession } from "@/domain/chat/sessionPresentation";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import {
  BACKGROUND_AGENT_STATUS,
  type ActivityItem,
  type BackgroundAgent,
  type BackgroundAgentStatus
} from "@/stores/activity-types";
import type { State } from "@/stores/types";

export type { BackgroundAgent } from "@/stores/activity-types";
type AgentActivityInput = Pick<
  State,
  "backgroundAgents" | "running" | "currentSessionId" | "currentRunId" | "acceptedRunObservation"
>;
let activityRowsCache:
  | (AgentActivityInput & {
      readonly source: Record<string, BackgroundAgent>;
      readonly rows: Record<string, BackgroundAgent>;
    })
  | undefined;

export function selectAgentActivityRows(
  state: AgentActivityInput
): Record<string, BackgroundAgent> {
  const { backgroundAgents, running, currentSessionId, currentRunId, acceptedRunObservation } =
    state;
  const source = backgroundAgents.rows;
  if (
    activityRowsCache?.source === source &&
    activityRowsCache.running === running &&
    activityRowsCache.currentSessionId === currentSessionId &&
    activityRowsCache.currentRunId === currentRunId &&
    activityRowsCache.acceptedRunObservation === acceptedRunObservation
  )
    return activityRowsCache.rows;
  let rows = source;
  if (
    running &&
    currentSessionId !== null &&
    currentRunId !== null &&
    acceptedRunObservation?.sessionId === currentSessionId &&
    acceptedRunObservation.runId === currentRunId
  ) {
    const match = Object.entries(source).find(
      ([, agent]) => agent.childSessionId === currentSessionId
    );
    if (
      match !== undefined &&
      (match[1].latestRunId ?? match[1].activeRunId) !== currentRunId &&
      match[1].latestEventSequence !== null &&
      acceptedRunObservation.sequence > match[1].latestEventSequence
    ) {
      rows = {
        ...source,
        [match[0]]: {
          ...match[1],
          status: "running",
          activeRunId: currentRunId,
          latestRunId: currentRunId,
          currentActivity: null
        }
      };
    }
  }
  activityRowsCache = {
    backgroundAgents,
    source,
    running,
    currentSessionId,
    currentRunId,
    acceptedRunObservation,
    rows
  };
  return rows;
}

export interface BackgroundAgentsDomainState {
  rows: Record<string, BackgroundAgent>;
}
export const createBackgroundAgentsDomainState = (): BackgroundAgentsDomainState => ({ rows: {} });
export const backgroundAgentKey = (sessionId: string, taskId: string): string =>
  `${sessionId}:${taskId}`;
const isStaleAgent = (prev: BackgroundAgent | undefined, next: BackgroundAgent): boolean =>
  prev !== undefined &&
  (next.updatedAt < prev.updatedAt ||
    (prev.currentActivity !== null &&
      next.currentActivity?.run_id === prev.currentActivity.run_id &&
      next.currentActivity.sequence < prev.currentActivity.sequence));

export function reduceBackgroundAgentUpsert(
  state: BackgroundAgentsDomainState,
  agent: BackgroundAgent
): BackgroundAgentsDomainState {
  const key = backgroundAgentKey(agent.sessionId, agent.taskId);
  const prev = state.rows[key];
  if (isStaleAgent(prev, agent)) return state;
  const next: BackgroundAgent = { ...prev, ...agent };
  return prev && replaceEqualDeep(prev, next) === prev
    ? state
    : { ...state, rows: { ...state.rows, [key]: next } };
}

const activityText = (text: ActivityText) =>
  text.kind === ACTIVITY_TEXT.stated ? text.text : null;
const stateText = (text: string | null): ActivityText =>
  text === null ? { kind: ACTIVITY_TEXT.unstated } : { kind: ACTIVITY_TEXT.stated, text };

export const sessionActivityOf = (
  activity: RunActivity
): Extract<SessionActivity, { readonly kind: typeof SESSION_ACTIVITY.running }> => ({
  kind: SESSION_ACTIVITY.running,
  run_id: activity.run_id,
  sequence: activity.sequence,
  purpose: stateText(activity.purpose),
  run_purpose: stateText(activity.run_purpose),
  operations: activity.operations.map((op) => ({ id: op.id, text: stateText(op.text) }))
});

export type LiveSessionActivityUpdate = Extract<
  AutomationEvent,
  { readonly type: "session_run_activity" }
>["activity"];

const liveSessionActivities = new Map<string, LiveSessionActivityUpdate>();

export function clearLiveSessionActivity(): void {
  liveSessionActivities.clear();
}

export function isStaleLiveSessionActivity(
  sessionId: string,
  runId: string,
  sequence: number
): boolean {
  const cached = liveSessionActivities.get(sessionId);
  return cached !== undefined && cached.run_id === runId && sequence <= cached.sequence;
}

export function recordLiveSessionActivity(
  sessionId: string,
  update: LiveSessionActivityUpdate
): boolean {
  const previous = liveSessionActivities.get(sessionId);
  if (
    previous !== undefined &&
    previous.run_id === update.run_id &&
    update.sequence < previous.sequence
  )
    return false;
  liveSessionActivities.set(sessionId, update);
  return true;
}

export function applyLiveSessionActivity(session: SessionListItem): SessionListItem {
  const cached = liveSessionActivities.get(session.session_id);
  if (cached === undefined) return session;
  const activeId = activeRunId(session.run);
  if (activeId === null) {
    const settledId = session.run.kind === SESSION_RUN.settled ? session.run.run_id : null;
    if (settledId === cached.run_id) liveSessionActivities.delete(session.session_id);
    return session;
  }
  if (activeId !== cached.run_id) return session;
  const currentSeq =
    session.current_activity.kind === SESSION_ACTIVITY.running &&
    session.current_activity.run_id === cached.run_id
      ? session.current_activity.sequence
      : -1;
  if (cached.sequence <= currentSeq) return session;
  return {
    ...session,
    current_activity:
      cached.kind === SESSION_ACTIVITY.running ? cached : { kind: SESSION_ACTIVITY.idle }
  };
}

export function runActivityOf(activity: SessionActivity): RunActivity | null {
  if (activity.kind !== SESSION_ACTIVITY.running) return null;
  return {
    run_id: activity.run_id,
    sequence: activity.sequence,
    description: null,
    active_tool_call_ids: activity.operations.map((op) => op.id),
    run_purpose: activityText(activity.run_purpose),
    operations: activity.operations.map((op) => ({ id: op.id, text: activityText(op.text) })),
    purpose: activityText(activity.purpose)
  };
}

const RUN_STATUS_TO_AGENT: Record<string, BackgroundAgentStatus> = {
  pending: "running",
  running: "running",
  completed: "completed",
  error: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted"
};
const runStatusAgentStatus = (run: SessionRun): BackgroundAgentStatus =>
  run.kind === SESSION_RUN.none
    ? "interrupted"
    : (RUN_STATUS_TO_AGENT[run.status] ?? "interrupted");

export function backgroundAgentFromSession(session: SessionListItem): BackgroundAgent | null {
  const parent = session.parent;
  if (
    !isAgentSession(session) ||
    parent.kind !== SESSION_PARENT.agent ||
    isSystemRun(session.presentation)
  )
    return null;
  const baseStatus = runStatusAgentStatus(session.run);
  const status =
    (runIsActive(session.run) || baseStatus === BACKGROUND_AGENT_STATUS.running) &&
    (session.pending_approvals_count > 0 || session.pending_connections_count > 0)
      ? "waiting"
      : baseStatus;
  const [createdAt, updatedAt] = [
    Date.parse(session.started_at),
    Date.parse(session.last_activity)
  ];
  return {
    taskId: session.session_id,
    activeRunId: activeRunId(session.run),
    latestRunId: session.run.kind === SESSION_RUN.none ? null : session.run.run_id,
    latestEventSequence: session.latest_event_seq,
    currentActivity: runIsActive(session.run) ? runActivityOf(session.current_activity) : null,
    spaceId: spaceIdOf(session.space),
    agentRef: session.public_ref,
    sessionId: parent.session_id,
    childSessionId: session.session_id,
    command: nameText(session.name)?.trim() || "Agent",
    status,
    parentToolCallId: parent.tool_call_id,
    parentStepToolCallId:
      parent.step.kind === SESSION_PARENT_STEP.step ? parent.step.tool_call_id : null,
    parentRunId: parent.run_id,
    parentTurnId: parent.parent_turn_id,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0
  };
}

export function reduceBackgroundAgentsFromSessions(
  state: BackgroundAgentsDomainState,
  sessions: readonly SessionListItem[]
): BackgroundAgentsDomainState {
  const rows: Record<string, BackgroundAgent> = {};
  for (const session of sessions) {
    const agent = backgroundAgentFromSession(applyLiveSessionActivity(session));
    if (!agent) continue;
    const key = backgroundAgentKey(agent.sessionId, agent.taskId);
    const previous = state.rows[key];
    rows[key] = previous !== undefined && isStaleAgent(previous, agent) ? previous : agent;
  }
  return { ...state, rows };
}

export function findBackgroundAgentForActivityItem(
  rows: Record<string, BackgroundAgent>,
  item: ActivityItem,
  sessionId: string | null
): BackgroundAgent | undefined {
  if (!sessionId) return undefined;
  const child = item.semanticKind === "agent" ? item.childAgent : undefined;
  return Object.values(rows).find(
    (agent) =>
      agent.sessionId === sessionId &&
      ((agent.agentRef !== null && agent.agentRef === child?.sessionRef) ||
        (agent.parentToolCallId !== null && agent.parentToolCallId === item.id) ||
        (Boolean(agent.childSessionId) && agent.childSessionId === child?.childSessionId) ||
        agent.taskId === child?.childRunId ||
        agent.taskId === item.runId)
  );
}

const MAX_AGENT_DEPTH = 64;
export function agentsWorkingFor(
  rows: Record<string, BackgroundAgent>,
  rootSessionId: string,
  order: "oldest" | "nearest" = "oldest"
): BackgroundAgent[] {
  const agents = Object.values(rows);
  const parentOf = new Map(
    agents.flatMap((agent) =>
      agent.childSessionId ? [[agent.childSessionId, agent.sessionId] as const] : []
    )
  );
  const depthFromRoot = (sessionId: string): number | undefined => {
    let at: string | undefined = sessionId;
    for (let depth = 0; at !== undefined && depth < MAX_AGENT_DEPTH; depth += 1) {
      if (at === rootSessionId) return depth;
      at = parentOf.get(at);
    }
    return undefined;
  };
  return agents
    .flatMap((agent) => {
      if (!isActiveAgentStatus(agent.status)) return [];
      const depth = depthFromRoot(agent.sessionId);
      return depth === undefined ? [] : [{ agent, depth }];
    })
    .sort(
      (a, b) =>
        (order === "nearest" ? a.depth - b.depth : 0) ||
        a.agent.createdAt - b.agent.createdAt ||
        a.agent.taskId.localeCompare(b.agent.taskId)
    )
    .map(({ agent }) => agent);
}

export function delegatedWorkState({
  rows,
  sessionId
}: {
  rows: Record<string, BackgroundAgent>;
  sessionId: string | null;
}): "running" | "waiting" | "stopping" | undefined {
  if (sessionId === null) return undefined;
  const agents = agentsWorkingFor(rows, sessionId);
  if (agents.some((agent) => agent.status === BACKGROUND_AGENT_STATUS.waiting)) return "waiting";
  if (agents.some((agent) => agent.status === BACKGROUND_AGENT_STATUS.running)) return "running";
  if (agents.some((agent) => agent.status === BACKGROUND_AGENT_STATUS.cancelRequested))
    return "stopping";
  return undefined;
}
