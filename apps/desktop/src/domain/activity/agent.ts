import type { ActivityItem, AgentCallItem, ScriptCallItem } from "@/stores/activity-types";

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

export function activityItemStatus(item: ActivityItem): "ongoing" | "executed" {
  if (item.status) return item.status;
  const taskStatus = agentTaskStatus(item);
  if (taskStatus === "running") return "ongoing";
  if (taskStatus != null) return "executed";
  return item.result == null ? "ongoing" : "executed";
}
