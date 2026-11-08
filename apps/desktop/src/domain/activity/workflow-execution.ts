import type { WorkflowStatus } from "@arden-hq/protocol/workflows";

export interface RunState {
  readonly label:
    | "Running"
    | "Completed"
    | "Failed"
    | "Stopped"
    | "Needs review"
    | "Queued"
    | "Waiting for input"
    | "Stopping";
  readonly tone: "neutral" | "success" | "warning" | "danger";
}

export function workflowRunState(status: WorkflowStatus): RunState {
  switch (status) {
    case "running":
      return { label: "Running", tone: "neutral" };
    case "succeeded":
      return { label: "Completed", tone: "success" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "cancelled":
      return { label: "Stopped", tone: "warning" };
    case "needs_attention":
      return { label: "Needs review", tone: "warning" };
    case "queued":
      return { label: "Queued", tone: "neutral" };
    case "needs_input":
      return { label: "Waiting for input", tone: "warning" };
    case "cancelling":
      return { label: "Stopping", tone: "neutral" };
    default:
      return { label: "Running", tone: "neutral" };
  }
}
