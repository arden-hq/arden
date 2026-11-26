import {
  ACTIVITY_ITEM_STATUS,
  ACTIVITY_ITEM_TASK_STATUS,
  type ActivityItem,
  type AgentCallItem,
  type ScriptCallItem
} from "@/stores/activity-types";

export const SEMANTIC_KIND_AGENT = "agent" as const;
export const SEMANTIC_KIND_CODE = "code" as const;

export function isAgent(item: ActivityItem): item is AgentCallItem {
  return item.semanticKind === SEMANTIC_KIND_AGENT;
}

export function isCodeMode(item: ActivityItem): item is ScriptCallItem {
  return item.semanticKind === SEMANTIC_KIND_CODE;
}

export function agentTaskStatus(item: ActivityItem): AgentCallItem["taskStatus"] {
  return isAgent(item) ? item.taskStatus : null;
}

export function activityItemStatus(item: ActivityItem): ActivityItem["status"] {
  if (item.status) return item.status;
  const taskStatus = agentTaskStatus(item);
  if (taskStatus === ACTIVITY_ITEM_TASK_STATUS.running) return ACTIVITY_ITEM_STATUS.ongoing;
  if (taskStatus != null) return ACTIVITY_ITEM_STATUS.executed;
  return item.result == null ? ACTIVITY_ITEM_STATUS.ongoing : ACTIVITY_ITEM_STATUS.executed;
}
