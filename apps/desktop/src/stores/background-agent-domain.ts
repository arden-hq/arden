import { isSystemRun } from "@arden-hq/protocol/views";
import { isActiveAgentStatus, parseAgentStatus } from "@/domain/run/agentStatus";
import type { ActivityItem, BackgroundAgent, BackgroundAgentStatus, State } from "@/stores/types";
import type { SessionListItem } from "@/api/types";
import { isAgentSession } from "@/domain/chat/sessionPresentation";

export type { BackgroundAgent } from "@/stores/types";

type AgentActivityInput = Pick<
  State,
  "backgroundAgents" | "running" | "currentSessionId" | "currentRunId" | "acceptedRunObservation"
>;
let activityRowsCache:
  | {
      readonly source: Record<string, BackgroundAgent>;
      readonly running: boolean;
      readonly sessionId: string | null;
      readonly runId: string | null;
      readonly observation: State["acceptedRunObservation"];
      readonly rows: Record<string, BackgroundAgent>;
    }
  | undefined;

export function selectAgentActivityRows(
  state: AgentActivityInput
): Record<string, BackgroundAgent> {
  const source = state.backgroundAgents.rows;
  const {
    running,
    currentSessionId: sessionId,
    currentRunId: runId,
    acceptedRunObservation: observation
  } = state;
  if (
    activityRowsCache?.source === source &&
    activityRowsCache.running === running &&
    activityRowsCache.sessionId === sessionId &&
    activityRowsCache.runId === runId &&
    activityRowsCache.observation === observation
  )
    return activityRowsCache.rows;
  let rows = source;
  if (
    running &&
    sessionId !== null &&
    runId !== null &&
    observation?.sessionId === sessionId &&
    observation.runId === runId
  ) {
    const match = Object.entries(source).find(([, agent]) => agent.childSessionId === sessionId);
    if (
      match !== undefined &&
      (match[1].latestRunId ?? match[1].activeRunId) !== runId &&
      match[1].latestEventSequence !== undefined &&
      observation.sequence > match[1].latestEventSequence
    ) {
      const [key, agent] = match;
      rows = {
        ...source,
        [key]: {
          ...agent,
          status: "running",
          activeRunId: runId,
          latestRunId: runId,
          currentActivity: undefined
        }
      };
    }
  }
  activityRowsCache = { source, running, sessionId, runId, observation, rows };
  return rows;
}

export interface BackgroundAgentsDomainState {
  rows: Record<string, BackgroundAgent>;
}

export type BackgroundAgentUpsert = Omit<BackgroundAgent, "createdAt" | "updatedAt"> & {
  createdAt?: number;
  updatedAt?: number;
};

export function createBackgroundAgentsDomainState(): BackgroundAgentsDomainState {
  return { rows: {} };
}

export function backgroundAgentKey(sessionId: string, taskId: string): string {
  return `${sessionId}:${taskId}`;
}

function isActiveBackgroundAgent(agent: Pick<BackgroundAgent, "status">): boolean {
  return isActiveAgentStatus(agent.status);
}

export function reduceBackgroundAgentUpsert(
  state: BackgroundAgentsDomainState,
  agent: BackgroundAgentUpsert,
  now = Date.now()
): BackgroundAgentsDomainState {
  const key = backgroundAgentKey(agent.sessionId, agent.taskId);
  const prev = state.rows[key];
  if (prev !== undefined && agent.updatedAt !== undefined && agent.updatedAt < prev.updatedAt) {
    return state;
  }
  if (
    prev?.currentActivity &&
    agent.currentActivity?.run_id === prev.currentActivity.run_id &&
    agent.currentActivity.sequence < prev.currentActivity.sequence
  )
    return state;
  const next: BackgroundAgent = {
    ...prev,
    ...agent,
    status: normalizeBackgroundAgentStatus(agent.status),
    createdAt: agent.createdAt ?? prev?.createdAt ?? now,
    updatedAt: agent.updatedAt ?? now
  };

  if (
    prev &&
    isEquivalentBackgroundAgent(prev, next) &&
    (agent.updatedAt === undefined || prev.updatedAt === next.updatedAt)
  ) {
    return state;
  }

  return {
    ...state,
    rows: {
      ...state.rows,
      [key]: next
    }
  };
}

function isEquivalentBackgroundAgent(prev: BackgroundAgent, next: BackgroundAgent): boolean {
  return (
    prev.taskId === next.taskId &&
    prev.activeRunId === next.activeRunId &&
    prev.latestRunId === next.latestRunId &&
    prev.latestEventSequence === next.latestEventSequence &&
    prev.spaceId === next.spaceId &&
    prev.agentRef === next.agentRef &&
    prev.sessionId === next.sessionId &&
    prev.childSessionId === next.childSessionId &&
    prev.command === next.command &&
    prev.status === next.status &&
    prev.detail === next.detail &&
    prev.currentActivity?.sequence === next.currentActivity?.sequence &&
    prev.currentActivity?.run_id === next.currentActivity?.run_id &&
    prev.resultRef === next.resultRef &&
    prev.parentToolCallId === next.parentToolCallId &&
    prev.parentRunId === next.parentRunId &&
    prev.createdAt === next.createdAt
  );
}

export function backgroundAgentFromSession(session: SessionListItem): BackgroundAgent | null {
  if (!isAgentSession(session) || !session.parent_session_id || isSystemRun(session)) return null;
  const createdAt = Date.parse(session.started_at);
  const updatedAt = Date.parse(session.last_activity);
  return {
    taskId: session.session_id,
    activeRunId: session.active_run_id ?? undefined,
    latestRunId: session.latest_run_id ?? session.active_run_id ?? undefined,
    latestEventSequence: session.latest_event_seq ?? undefined,
    currentActivity:
      session.current_activity?.run_id === session.active_run_id && session.is_active
        ? (session.current_activity ?? undefined)
        : undefined,
    spaceId: session.space_id ?? null,
    agentRef: session.public_ref ?? undefined,
    sessionId: session.parent_session_id,
    childSessionId: session.session_id,
    command: session.name?.trim() || "Agent",
    status: backgroundAgentStatusFromSession(session),
    parentToolCallId: session.parent_tool_call_id ?? undefined,
    parentRunId: session.parent_run_id ?? undefined,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0
  };
}

function backgroundAgentStatusFromSession(session: SessionListItem): BackgroundAgentStatus {
  const status = runStatusAgentStatus(session.run_status);
  if (!session.is_active && status !== "running") return status;
  if ((session.pending_approvals_count ?? 0) > 0 || (session.pending_connections_count ?? 0) > 0) {
    return "waiting";
  }
  return "running";
}

function runStatusAgentStatus(status: SessionListItem["run_status"]): BackgroundAgentStatus {
  switch (status) {
    case "pending":
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "error":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "interrupted":
    case null:
    case undefined:
      return "interrupted";
  }
}

export function reduceBackgroundAgentsFromSessions(
  state: BackgroundAgentsDomainState,
  sessions: readonly SessionListItem[]
): BackgroundAgentsDomainState {
  const rows: Record<string, BackgroundAgent> = {};
  for (const session of sessions) {
    const agent = backgroundAgentFromSession(session);
    if (!agent) continue;
    const key = backgroundAgentKey(agent.sessionId, agent.taskId);
    const previous = state.rows[key];
    rows[key] =
      previous !== undefined &&
      (previous.updatedAt > agent.updatedAt ||
        (previous.currentActivity !== undefined &&
          previous.currentActivity.run_id === agent.currentActivity?.run_id &&
          previous.currentActivity.sequence > agent.currentActivity.sequence))
        ? previous
        : agent;
  }
  return {
    ...state,
    rows
  };
}

function normalizeBackgroundAgentStatus(
  status: BackgroundAgentStatus | string | null | undefined
): BackgroundAgentStatus {
  const known = parseAgentStatus(status);
  if (known !== undefined) return known;
  return status === "activity" || status === "started" ? "running" : "interrupted";
}

export function findBackgroundAgentForActivityItem(
  rows: Record<string, BackgroundAgent>,
  item: ActivityItem,
  sessionId: string | null
): BackgroundAgent | undefined {
  if (!sessionId) return undefined;
  const child = item.semanticKind === "agent" ? item.childAgent : undefined;
  for (const agent of Object.values(rows)) {
    if (agent.sessionId !== sessionId) continue;
    if (agent.agentRef && agent.agentRef === child?.agentRef) {
      return agent;
    }
    if (
      agent.parentToolCallId &&
      (agent.parentToolCallId === item.id || agent.parentToolCallId === child?.parentToolCallId)
    ) {
      return agent;
    }
    if (agent.childSessionId && agent.childSessionId === child?.childSessionId) {
      return agent;
    }
    if (agent.taskId === child?.childRunId || agent.taskId === item.runId) {
      return agent;
    }
  }
  return undefined;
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
      if (!isActiveBackgroundAgent(agent)) return [];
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
  if (agents.some((agent) => agent.status === "running")) return "running";
  if (agents.some((agent) => agent.status === "cancel_requested")) return "stopping";
  return agents.length > 0 ? "waiting" : undefined;
}
