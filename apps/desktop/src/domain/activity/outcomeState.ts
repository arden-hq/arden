import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { activityItemStatus, agentTaskStatus } from "@/domain/activity/agent";
import type { ActivityItem } from "@/stores";
import { toolDisplay } from "@/domain/tool-display";

export function activityOutcomeState(
  item: ActivityItem | null,
  pendingApproval = false
): {
  label:
    | "Running"
    | "Completed"
    | "Failed"
    | "Cancelled"
    | "Interrupted"
    | typeof DECISION_WORD.denied
    | "Uncertain"
    | "Blocked"
    | "Awaiting approval";
  tone: "neutral" | "success" | "warning" | "danger";
} {
  if (pendingApproval) return { label: "Awaiting approval", tone: "warning" };
  if (!item || activityItemStatus(item) === "ongoing") return { label: "Running", tone: "neutral" };
  const taskStatus = agentTaskStatus(item);
  if (taskStatus === "cancelled") return { label: "Cancelled", tone: "warning" };
  if (taskStatus === "interrupted") return { label: "Interrupted", tone: "warning" };
  if (item.outcome?.status === "denied") return { label: DECISION_WORD.denied, tone: "warning" };
  if (item.outcome?.status === "uncertain") return { label: "Uncertain", tone: "warning" };
  if (taskStatus === "failed" || item.error || item.outcome?.status === "failed") {
    return { label: "Failed", tone: "danger" };
  }
  if (toolDisplay(item.kind).row === "blocked" || isBlockedReport(item)) {
    return { label: "Blocked", tone: "warning" };
  }
  return { label: "Completed", tone: "success" };
}

function isBlockedReport(item: ActivityItem): boolean {
  if (toolDisplay(item.kind).row !== "report" || item.args === undefined) return false;
  try {
    const args: unknown = JSON.parse(item.args);
    return typeof args === "object" && args !== null && "event" in args && args.event === "blocked";
  } catch {
    return false;
  }
}
