import type { RunActivity } from "@arden-hq/protocol/chat";
import {
  ACTIVITY_TEXT,
  activeRunId,
  nameText,
  runIsActive,
  SESSION_ACTIVITY,
  SESSION_PARENT,
  SESSION_PARENT_STEP,
  SESSION_RUN,
  spaceIdOf,
  type ActivityText,
  type SessionActivity,
  type SessionRun
} from "@arden-hq/protocol/sessions";
import { isSystemRun } from "@arden-hq/protocol/views";
import { isActiveAgentStatus, parseAgentStatus } from "@/domain/run/agentStatus";
import {
  type ActivityItem,
  type BackgroundAgent,
  type BackgroundAgentStatus,
  BACKGROUND_AGENT_STATUS,
  SEMANTIC_KIND
} from "@/stores/activity-types";
import type { State } from "@/stores/types";
import type { SessionListItem } from "@/api/types";
import { isAgentSession } from "@/domain/chat/sessionPresentation";
import { RUNTIME_RUN_STATUS } from "@/lib/protocolValues/chat";

export type { BackgroundAgent } from "@/stores/activity-types";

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
      match[1].latestEventSequence !== null &&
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
          currentActivity: null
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
  agent: BackgroundAgent
): BackgroundAgentsDomainState {
  const key = backgroundAgentKey(agent.sessionId, agent.taskId);
  const prev = state.rows[key];
  if (prev !== undefined && agent.updatedAt < prev.updatedAt) {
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
    status: normalizeBackgroundAgentStatus(agent.status)
  };

  if (prev && isEquivalentBackgroundAgent(prev, next) && prev.updatedAt === next.updatedAt) {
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
    prev.currentActivity?.sequence === next.currentActivity?.sequence &&
    prev.currentActivity?.run_id === next.currentActivity?.run_id &&
    prev.parentToolCallId === next.parentToolCallId &&
    prev.parentStepToolCallId === next.parentStepToolCallId &&
    prev.parentRunId === next.parentRunId &&
    prev.parentTurnId === next.parentTurnId &&
    prev.createdAt === next.createdAt
  );
}

const activityText = (text: ActivityText): string | null =>
  text.kind === ACTIVITY_TEXT.stated ? text.text : null;

const stateText = (text: string | null): ActivityText =>
  text === null ? { kind: ACTIVITY_TEXT.unstated } : { kind: ACTIVITY_TEXT.stated, text };

export function sessionActivityOf(activity: RunActivity): SessionActivity {
  return {
    kind: SESSION_ACTIVITY.running,
    run_id: activity.run_id,
    sequence: activity.sequence,
    purpose: stateText(activity.purpose),
    run_purpose: stateText(activity.run_purpose),
    operations: activity.operations.map((operation) => ({
      id: operation.id,
      text: stateText(operation.text)
    }))
  };
}

export function runActivityOf(activity: SessionActivity): RunActivity | null {
  if (activity.kind !== SESSION_ACTIVITY.running) return null;
  return {
    run_id: activity.run_id,
    sequence: activity.sequence,
    description: null,
    active_tool_call_ids: activity.operations.map((operation) => operation.id),
    run_purpose: activityText(activity.run_purpose),
    operations: activity.operations.map((operation) => ({
      id: operation.id,
      text: activityText(operation.text)
    })),
    purpose: activityText(activity.purpose)
  };
}

export function backgroundAgentFromSession(session: SessionListItem): BackgroundAgent | null {
  const parent = session.parent;
  if (
    !isAgentSession(session) ||
    parent.kind !== SESSION_PARENT.agent ||
    isSystemRun(session.presentation)
  )
    return null;
  const createdAt = Date.parse(session.started_at);
  const updatedAt = Date.parse(session.last_activity);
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
    status: backgroundAgentStatusFromSession(session),
    parentToolCallId: parent.tool_call_id,
    parentStepToolCallId:
      parent.step.kind === SESSION_PARENT_STEP.step ? parent.step.tool_call_id : null,
    parentRunId: parent.run_id,
    parentTurnId: parent.parent_turn_id,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0
  };
}

function backgroundAgentStatusFromSession(session: SessionListItem): BackgroundAgentStatus {
  const status = runStatusAgentStatus(session.run);
  if (!runIsActive(session.run) && status !== BACKGROUND_AGENT_STATUS.running) return status;
  if (session.pending_approvals_count > 0 || session.pending_connections_count > 0) {
    return "waiting";
  }
  return "running";
}

function runStatusAgentStatus(run: SessionRun): BackgroundAgentStatus {
  if (run.kind === SESSION_RUN.none) return "interrupted";
  switch (run.status) {
    case RUNTIME_RUN_STATUS.pending:
    case RUNTIME_RUN_STATUS.running:
      return "running";
    case RUNTIME_RUN_STATUS.completed:
      return "completed";
    case RUNTIME_RUN_STATUS.error:
      return "failed";
    case RUNTIME_RUN_STATUS.cancelled:
      return "cancelled";
    case RUNTIME_RUN_STATUS.interrupted:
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
        (previous.currentActivity !== null &&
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

const LEGACY_RUNNING_STATUSES: ReadonlySet<unknown> = new Set(["activity", "started"]);

function normalizeBackgroundAgentStatus(
  status: BackgroundAgentStatus | string | null | undefined
): BackgroundAgentStatus {
  const known = parseAgentStatus(status);
  if (known !== undefined) return known;
  return LEGACY_RUNNING_STATUSES.has(status) ? "running" : "interrupted";
}

export function findBackgroundAgentForActivityItem(
  rows: Record<string, BackgroundAgent>,
  item: ActivityItem,
  sessionId: string | null
): BackgroundAgent | undefined {
  if (!sessionId) return undefined;
  const child = item.semanticKind === SEMANTIC_KIND.agent ? item.childAgent : undefined;
  for (const agent of Object.values(rows)) {
    if (agent.sessionId !== sessionId) continue;
    if (agent.agentRef !== null && agent.agentRef === child?.sessionRef) {
      return agent;
    }
    if (agent.parentToolCallId !== null && agent.parentToolCallId === item.id) {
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

const ORDER = { oldest: "oldest", nearest: "nearest" } as const;
type Order = (typeof ORDER)[keyof typeof ORDER];

export function agentsWorkingFor(
  rows: Record<string, BackgroundAgent>,
  rootSessionId: string,
  order: Order = "oldest"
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
        (order === ORDER.nearest ? a.depth - b.depth : 0) ||
        a.agent.createdAt - b.agent.createdAt ||
        a.agent.taskId.localeCompare(b.agent.taskId)
    )
    .map(({ agent }) => agent);
}

export const DELEGATED_WORK_STATE = {
  running: "running",
  waiting: "waiting",
  stopping: "stopping"
} as const;
type DelegatedWorkState = (typeof DELEGATED_WORK_STATE)[keyof typeof DELEGATED_WORK_STATE];

export function delegatedWorkState({
  rows,
  sessionId
}: {
  rows: Record<string, BackgroundAgent>;
  sessionId: string | null;
}): DelegatedWorkState | undefined {
  if (sessionId === null) return undefined;
  const agents = agentsWorkingFor(rows, sessionId);
  if (agents.some((agent) => agent.status === BACKGROUND_AGENT_STATUS.running)) return "running";
  if (agents.some((agent) => agent.status === BACKGROUND_AGENT_STATUS.cancelRequested))
    return "stopping";
  return agents.length > 0 ? "waiting" : undefined;
}
