import { RUN_STATUS } from "@arden-hq/protocol/chat";
import { attemptRun } from "@/stores/code-mode";
import {
  isLiveWorkflowStatus,
  type ScriptAgent,
  type ScriptAgentAttempt,
  type ScriptDetail,
  type WorkflowStatus
} from "@arden-hq/protocol/workflows";
import type { ActivityItem } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import { activityItemsOf } from "@/stores/activity-item";
import {
  SCRIPT_DATA_KIND,
  codeModeTraceFromData,
  traceHasWork,
  type CodeModeTrace,
  type CodeModeTraceAgent,
  CODE_MODE_TRACE_AGENT_STATUS
} from "@/stores/code-mode";

export interface PeekWorkflowRun {
  itemId: string;
  title: string | null;
  workflowRef: string;
  version: number;
  status: WorkflowStatus;
  phases: readonly string[];
  agents: readonly CodeModeTraceAgent[];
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
  const title = item.displayTitle?.trim() || item.displayName?.trim() || null;
  const run: PeekWorkflowRun = {
    itemId: item.id,
    title,
    workflowRef: detached.workflowRef,
    version: detached.version,
    status: detached.status,
    phases: item.codeModeTrace.phases,
    agents: item.codeModeTrace.agents,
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
  return (
    workflowRunsFromMessages(messages).find((run) => run.workflowRef === workflowRef)?.title ??
    undefined
  );
}

const EMPTY_TRACE: CodeModeTrace = {
  phases: [],
  tools: [],
  agents: [],
  detached: null,
  deliverables: [],
  subcalls: null,
  replReset: null
};

export function settledTrace(
  detail: ScriptDetail,
  run: PeekWorkflowRun
): CodeModeTrace | undefined {
  const { status, version, attempt, workflow_ref: workflowRef } = detail.script;
  if (workflowRef !== run.workflowRef || version < run.version) return undefined;
  const currentExecution = detail.executions.findLast((execution) => execution.attempt === attempt);
  const decoded =
    currentExecution === undefined
      ? undefined
      : codeModeTraceFromData({
          ...currentExecution.data,
          kind: SCRIPT_DATA_KIND.script,
          detached: undefined
        });
  const current =
    decoded === undefined
      ? undefined
      : { ...decoded, agents: settledAgents(decoded.agents, detail.agents, status, false) };
  const sameRunAttempt = run.trace.detached?.attempt === attempt;
  const hasTraceContent = (trace: CodeModeTrace): boolean =>
    traceHasWork(trace) || trace.replReset !== null;
  let base: CodeModeTrace;
  if (current !== undefined) {
    if (hasTraceContent(current)) base = current;
    else if (sameRunAttempt && hasTraceContent(run.trace)) base = run.trace;
    else base = current;
  } else if (sameRunAttempt) {
    base = run.trace;
  } else {
    base = EMPTY_TRACE;
  }
  const next: CodeModeTrace = {
    ...base,
    agents: settledAgents(base.agents, detail.agents, status, attempt === 1),
    detached: { workflowRef, version, attempt, status }
  };
  return JSON.stringify(next) === JSON.stringify(run.trace) ? undefined : next;
}

function attemptTraceStatus(attempt: ScriptAgentAttempt): "failed" | "completed" | "running" {
  const status = attemptRun(attempt)?.status;
  if (status === RUN_STATUS.completed) return "completed";
  if (status === RUN_STATUS.running || status === RUN_STATUS.pending) return "running";
  return "failed";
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
          ...(agent.status === CODE_MODE_TRACE_AGENT_STATUS.running &&
          !isLiveWorkflowRun({ status })
            ? { executionStatus: "unavailable" }
            : {})
        }
      ];
    }
    used.add(session.key);
    const selected =
      session.attempts.find((child) => child.tool_call_id === agent.reusedToolCallId) ??
      session.attempts.find((child) => attemptRun(child)?.run_id === agent.runId) ??
      session.attempts.at(-1);
    let childStatus = session.status;
    if (selected) {
      childStatus = attemptTraceStatus(selected);
    }
    return [
      {
        ...agent,
        attempts: session.attempts,
        sessionRef: selected?.session_ref ?? session.session_ref,
        ...(selected !== undefined && attemptRun(selected) !== undefined
          ? { runId: attemptRun(selected)?.run_id ?? "" }
          : {}),
        executionStatus:
          agent.executionStatus === "invalid_output"
            ? "invalid_output"
            : ((selected && attemptRun(selected)?.status) ?? "unavailable"),
        status: agent.status === CODE_MODE_TRACE_AGENT_STATUS.failed ? "failed" : childStatus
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
      runId: (selected && attemptRun(selected)?.run_id) ?? null,
      reusedToolCallId: null,
      executionStatus: (selected && attemptRun(selected)?.status) ?? "unavailable"
    });
  }
  return agents;
}
