import { RUNTIME_RUN } from "@arden-hq/protocol/chat";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import {
  foregroundRunControl,
  NO_CONTROL_SIGNALS,
  type PrimaryRunControl
} from "@/domain/run/liveStatus";
import type { RuntimeRunStatus } from "@arden-hq/protocol";
import { isRunTerminalEvent } from "@arden-hq/protocol/chat";
import { type SessionDocumentSelection } from "@/session-sync/documentTypes";
import { SESSION_RUN_STATE_KIND } from "@/session-sync/stateMachineTypes";
import { RUN_FINISHED_EVENT_TYPE, RUNTIME_RUN_STATUS } from "@/lib/protocolValues/chat";

export const AGENT_PEEK_STATUS = {
  ...RUNTIME_RUN_STATUS,
  waiting: "waiting",
  unknown: "unknown"
} as const;
export type AgentPeekStatus = (typeof AGENT_PEEK_STATUS)[keyof typeof AGENT_PEEK_STATUS];

export function agentPeekState(
  selection: SessionDocumentSelection | undefined,
  fallback: RuntimeRunStatus | null | undefined
): { status: AgentPeekStatus; runId: string | undefined; control: PrimaryRunControl } {
  if (!selection)
    return { status: AGENT_PEEK_STATUS.unknown, runId: undefined, control: { kind: "none" } };
  if (selection.run.kind !== SESSION_RUN_STATE_KIND.running) {
    const terminal = selection.semanticEvents.findLast(isRunTerminalEvent);
    const runId =
      terminal?.run_id ??
      (selection.history.runtime.active_run.kind === RUNTIME_RUN.active
        ? selection.history.runtime.active_run.run.run_id
        : undefined);
    switch (terminal?.type) {
      case RUN_FINISHED_EVENT_TYPE.RUN_FINISHED:
        return { status: AGENT_PEEK_STATUS.completed, runId, control: { kind: "none" } };
      case RUN_FINISHED_EVENT_TYPE.runCancelled:
        return { status: AGENT_PEEK_STATUS.cancelled, runId, control: { kind: "none" } };
      case RUN_FINISHED_EVENT_TYPE.RUN_ERROR:
        return { status: AGENT_PEEK_STATUS.error, runId, control: { kind: "none" } };
      case undefined:
        return { status: fallback ?? AGENT_PEEK_STATUS.unknown, runId, control: { kind: "none" } };
    }
  }
  const runId = selection.run.runId;
  const approvals = new Set(
    selection.history.runtime.pending_approvals
      .filter((item) => !item.run_id || item.run_id === runId)
      .map((item) => item.tool_id)
  );
  const connections = new Map(
    selection.history.runtime.pending_connections
      .filter((item) => item.run_id === runId)
      .map((item) => [item.tool_id, item.label] as const)
  );
  for (const event of selection.semanticEvents) {
    if (!("run_id" in event) || event.run_id !== runId) continue;
    if (event.type === SERVER_EVENT_TYPE.approvalNeeded) approvals.add(event.tool_id);
    if (event.type === SERVER_EVENT_TYPE.approvalResolved) approvals.delete(event.tool_id);
    if (event.type === SERVER_EVENT_TYPE.connectionNeeded)
      connections.set(event.tool_id, event.label);
    if (event.type === SERVER_EVENT_TYPE.connectionResolved) connections.delete(event.tool_id);
  }
  const label = connections.values().next().value;
  const control = foregroundRunControl({
    ...NO_CONTROL_SIGNALS,
    approvalPending: approvals.size > 0,
    connectionLabel: label ?? null
  });
  return { status: approvals.size + connections.size > 0 ? "waiting" : "running", runId, control };
}
