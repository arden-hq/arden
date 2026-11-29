import { RUNTIME_RUN } from "@arden-hq/protocol/chat";
import {
  foregroundRunControl,
  NO_CONTROL_SIGNALS,
  type PrimaryRunControl
} from "@/domain/run/liveStatus";
import type { RuntimeRunStatus } from "@arden-hq/protocol";
import { isRunTerminalEvent } from "@arden-hq/protocol/chat";
import { type SessionDocumentSelection } from "@/session-sync/documentTypes";

export type AgentPeekStatus = RuntimeRunStatus | "waiting" | "unknown";

export function agentPeekState(
  selection: SessionDocumentSelection | undefined,
  fallback: RuntimeRunStatus | null | undefined
): { status: AgentPeekStatus; runId: string | undefined; control: PrimaryRunControl } {
  if (!selection) return { status: "unknown", runId: undefined, control: { kind: "none" } };
  if (selection.run.kind !== "running") {
    const terminal = selection.semanticEvents.findLast(isRunTerminalEvent);
    const runId =
      terminal?.run_id ??
      (selection.history.runtime.active_run.kind === RUNTIME_RUN.active
        ? selection.history.runtime.active_run.run.run_id
        : undefined);
    switch (terminal?.type) {
      case "RUN_FINISHED":
        return { status: "completed", runId, control: { kind: "none" } };
      case "run_cancelled":
        return { status: "cancelled", runId, control: { kind: "none" } };
      case "RUN_ERROR":
        return { status: "error", runId, control: { kind: "none" } };
      case undefined:
        return { status: fallback ?? "unknown", runId, control: { kind: "none" } };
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
    if (event.type === "approval_needed") approvals.add(event.tool_id);
    if (event.type === "approval_resolved") approvals.delete(event.tool_id);
    if (event.type === "connection_needed") connections.set(event.tool_id, event.label);
    if (event.type === "connection_resolved") connections.delete(event.tool_id);
  }
  const label = connections.values().next().value;
  const control = foregroundRunControl({
    ...NO_CONTROL_SIGNALS,
    approvalPending: approvals.size > 0,
    connectionLabel: label ?? null
  });
  return { status: approvals.size + connections.size > 0 ? "waiting" : "running", runId, control };
}
