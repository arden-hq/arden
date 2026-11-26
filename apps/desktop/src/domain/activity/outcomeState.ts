import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { activityItemStatus, agentTaskStatus } from "@/domain/activity/agent";
import type { ActivityItem } from "@/stores";
import { parseCallArgs } from "@arden-hq/protocol/views";
import { toolDisplay } from "@/domain/tool-display";
import { REPORT_TOOL_EVENT, TOOL_DISPLAY_ROW } from "@/lib/protocolValues/tools";
import { TOOL_OUTCOME_STATUS } from "@/lib/protocolValues/chat";
import { ACTIVITY_ITEM_STATUS, ACTIVITY_ITEM_TASK_STATUS } from "@/stores/activity-types";

export const OUTCOME_LABEL = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  denied: DECISION_WORD.denied,
  uncertain: "Uncertain",
  blocked: "Blocked",
  awaitingApproval: "Awaiting approval"
} as const;
type OutcomeLabel = (typeof OUTCOME_LABEL)[keyof typeof OUTCOME_LABEL];

export function activityOutcomeState(
  item: ActivityItem | null,
  pendingApproval = false
): {
  label: OutcomeLabel;
  tone: "neutral" | "success" | "warning" | "danger";
} {
  if (pendingApproval) return { label: OUTCOME_LABEL.awaitingApproval, tone: "warning" };
  if (!item || activityItemStatus(item) === ACTIVITY_ITEM_STATUS.ongoing)
    return { label: OUTCOME_LABEL.running, tone: "neutral" };
  const taskStatus = agentTaskStatus(item);
  if (taskStatus === ACTIVITY_ITEM_TASK_STATUS.cancelled)
    return { label: OUTCOME_LABEL.cancelled, tone: "warning" };
  if (taskStatus === ACTIVITY_ITEM_TASK_STATUS.interrupted)
    return { label: OUTCOME_LABEL.interrupted, tone: "warning" };
  if (item.outcome?.status === TOOL_OUTCOME_STATUS.denied)
    return { label: OUTCOME_LABEL.denied, tone: "warning" };
  if (item.outcome?.status === TOOL_OUTCOME_STATUS.uncertain)
    return { label: OUTCOME_LABEL.uncertain, tone: "warning" };
  if (
    taskStatus === ACTIVITY_ITEM_TASK_STATUS.failed ||
    item.error ||
    item.outcome?.status === TOOL_OUTCOME_STATUS.failed
  ) {
    return { label: OUTCOME_LABEL.failed, tone: "danger" };
  }
  if (toolDisplay(item.kind).row === TOOL_DISPLAY_ROW.blocked || isBlockedReport(item)) {
    return { label: OUTCOME_LABEL.blocked, tone: "warning" };
  }
  return { label: OUTCOME_LABEL.completed, tone: "success" };
}

function isBlockedReport(item: ActivityItem): boolean {
  if (toolDisplay(item.kind).row !== TOOL_DISPLAY_ROW.report || item.args === null) return false;
  return parseCallArgs(item.args ?? undefined)?.event === REPORT_TOOL_EVENT.blocked;
}
