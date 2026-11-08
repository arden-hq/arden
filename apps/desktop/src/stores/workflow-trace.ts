import {
  isLiveWorkflowStatus,
  type ScriptAgent,
  type ScriptDetail,
  type WorkflowStatus
} from "@arden-hq/protocol/workflows";
import type { ActivityItem, UiMessage } from "@/stores/types";
import { activityItemsOf } from "@/stores/activity-item";
import {
  SCRIPT_DATA_KIND,
  codeModeTraceFromData,
  type CodeModeTrace,
  type CodeModeTraceAgent
} from "@/stores/code-mode";

export interface PeekWorkflowRun {
  itemId: string;
  rawToolCallId?: string | undefined;
  title?: string | undefined;
  workflowRef: string;
  version: number;
  status: WorkflowStatus;
  phases: string[];
  agents: CodeModeTraceAgent[];
  startedAt?: number | undefined;
  trace: CodeModeTrace;
}

export function isLiveWorkflowRun(run: Pick<PeekWorkflowRun, "status">): boolean {
  return isLiveWorkflowStatus(run.status);
}

const itemRunsCache = new WeakMap<ActivityItem, PeekWorkflowRun>();
const runsCache = new WeakMap<object, PeekWorkflowRun[]>();

export function workflowRunFromItem(item: ActivityItem): PeekWorkflowRun | undefined {
  const detached = item.codeModeTrace?.detached;
  if (!item.codeModeTrace || !detached) return undefined;
  const existing = itemRunsCache.get(item);
  if (existing) return existing;
  const title = item.displayTitle?.trim() || item.displayName?.trim() || undefined;
  const run: PeekWorkflowRun = {
    itemId: item.id,
    rawToolCallId: item.toolCallId,
    ...(title === undefined ? {} : { title }),
    workflowRef: detached.workflowRef,
    version: detached.version,
    status: detached.status,
    phases: item.codeModeTrace.phases,
    agents: item.codeModeTrace.agents,
    startedAt: item.startedAt,
    trace: item.codeModeTrace
  };
  itemRunsCache.set(item, run);
  return run;
}

export function workflowRunsFromMessages(
  messages: ReadonlyMap<string, UiMessage>
): PeekWorkflowRun[] {
  const cached = runsCache.get(messages);
  if (cached) return cached;
  const byRef = new Map<string, PeekWorkflowRun>();
  for (const message of messages.values()) {
    for (const item of activityItemsOf(message)) {
      const run = workflowRunFromItem(item);
      if (run) byRef.set(run.workflowRef, run);
    }
  }
  const runs = [...byRef.values()];
  runsCache.set(messages, runs);
  return runs;
}

export function workflowTitle(
  messages: ReadonlyMap<string, UiMessage>,
  workflowRef: string
): string | undefined {
  return workflowRunsFromMessages(messages).find((run) => run.workflowRef === workflowRef)?.title;
}

export function settledTrace(
  detail: ScriptDetail,
  run: PeekWorkflowRun
): CodeModeTrace | undefined {
  const { status, version, attempt, workflow_ref: workflowRef } = detail.script;
  if (workflowRef !== run.workflowRef || version < run.version) return undefined;
  const history = detail.executions.flatMap((execution) => {
    const trace = codeModeTraceFromData({
      ...execution.data,
      kind: SCRIPT_DATA_KIND.script,
      detached: undefined
    });
    return trace
      ? [
          {
            attempt: execution.attempt,
            trace: { ...trace, agents: settledAgents(trace.agents, detail.agents, status, false) }
          }
        ]
      : [];
  });
  const latest =
    history.findLast(
      (entry) =>
        entry.trace.phases.length + entry.trace.tools.length + entry.trace.agents.length > 0
    ) ?? history.at(-1);
  const base = latest?.trace ?? run.trace;
  const next: CodeModeTrace = {
    ...base,
    agents: settledAgents(base.agents, detail.agents, status),
    history,
    detached: { workflowRef, version, attempt, status }
  };
  return JSON.stringify(next) === JSON.stringify(run.trace) ? undefined : next;
}

function settledAgents(
  traced: ReadonlyArray<CodeModeTraceAgent>,
  sessions: ReadonlyArray<ScriptAgent>,
  status: WorkflowStatus,
  includeUnassigned = true
): CodeModeTraceAgent[] {
  const byKey = new Map(sessions.map((agent) => [agent.key, agent]));
  const used = new Set<string>();
  const agents = traced.flatMap((agent): CodeModeTraceAgent[] => {
    const session = agent.key ? byKey.get(agent.key) : undefined;
    if (!session) {
      if (!agent.key && sessions.length > 0 && includeUnassigned) return [];
      return [
        {
          ...agent,
          ...(agent.status === "running" && !isLiveWorkflowRun({ status })
            ? { executionStatus: "unavailable" }
            : {})
        }
      ];
    }
    used.add(session.key);
    const selected =
      session.attempts.find((child) => child.tool_call_id === agent.reusedToolCallId) ??
      session.attempts.find((child) => child.run_id === agent.runId) ??
      session.attempts.at(-1);
    let childStatus = session.status;
    if (selected) {
      childStatus = "failed";
      if (selected.status === "completed") childStatus = "completed";
      else if (selected.status === "running") childStatus = "running";
    }
    return [
      {
        ...agent,
        attempts: session.attempts,
        sessionRef: selected?.session_ref ?? session.session_ref,
        ...(selected?.run_id ? { runId: selected.run_id } : {}),
        executionStatus:
          agent.executionStatus === "invalid_output"
            ? "invalid_output"
            : (selected?.status ?? "unavailable"),
        status: agent.status === "failed" ? "failed" : childStatus
      }
    ];
  });
  if (!includeUnassigned) return agents;
  for (const session of sessions) {
    if (used.has(session.key)) continue;
    const selected = session.attempts.at(-1);
    agents.push({
      index: agents.length,
      key: session.key,
      label: session.label,
      mode: session.mode ?? "research",
      status: session.status,
      attempts: session.attempts,
      sessionRef: session.session_ref,
      ...(selected?.run_id ? { runId: selected.run_id } : {}),
      executionStatus: selected?.status ?? "unavailable"
    });
  }
  return agents;
}
