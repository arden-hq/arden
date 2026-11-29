import { isAskCall, isPublicActivityTool } from "@arden-hq/protocol/views";
import { activityItemStatus, isAgent } from "@/domain/activity/agent";
import { isConversationItem } from "@/domain/activity/trace";
import { agentsWorkingFor } from "@/stores/background-agent-domain";
import { isActiveAgentStatus, isTerminalAgentStatus } from "@/domain/run/agentStatus";
import type { ActivityItem, BackgroundAgent } from "@/stores/activity-types";
import type { ToolFacts } from "@/domain/tool-display";
import { TOOL_DISPLAY_ROW } from "@arden-hq/protocol/tools";
import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";

export const WORK_PEEK_SHOWN = 3;

export type StepState = "running" | "waiting" | "failed" | "done";

export function stepState(item: ActivityItem): StepState {
  if (item.error === true) return "failed";
  if (activityItemStatus(item) !== ACTIVITY_ITEM_STATUS.ongoing) return "done";
  return item.waiting === true || isAskCall(item.kind) ? "waiting" : "running";
}

export function hasStoredResult(item: ActivityItem): boolean {
  return item.toolExecution !== "provider";
}

export function isPeekTool(
  name: string,
  display: (name: string) => ToolFacts,
  presentation?: ActivityItem["presentation"]
): boolean {
  if (!isPublicActivityTool(name, presentation ?? undefined)) return false;
  const shown = display(name.toLowerCase());
  return shown.trail === undefined && shown.row !== TOOL_DISPLAY_ROW.skill;
}

export function isPeekStep(item: ActivityItem, display: (name: string) => ToolFacts): boolean {
  if (isAgent(item) || isConversationItem(item)) return false;
  return isPeekTool(item.kind, display, item.presentation);
}

export function startedByStep(
  agent: Pick<BackgroundAgent, "parentStepToolCallId">,
  step: Pick<ActivityItem, "id" | "toolCallId">
): boolean {
  return agent.parentStepToolCallId === (step.toolCallId ?? step.id);
}

export function foldTail<T>(
  items: readonly T[],
  cap: number,
  open: boolean
): {
  readonly hidden: number;
  readonly shown: readonly T[];
  readonly first: number;
} {
  if (open || items.length <= cap) return { hidden: 0, shown: items, first: 0 };
  const first = items.length - cap;
  return { hidden: first, shown: items.slice(first), first };
}

export function peekHelpers({
  rows,
  sessionId,
  spawnedChildIds,
  latestTurn
}: {
  rows: Readonly<Record<string, BackgroundAgent>>;
  sessionId: string;
  spawnedChildIds: readonly string[];
  latestTurn: boolean;
}): {
  readonly working: readonly BackgroundAgent[];
  readonly finished: readonly BackgroundAgent[];
} {
  const spawned = new Set(spawnedChildIds);
  const agents = Object.values(rows);
  const underChat = latestTurn ? agentsWorkingFor(rows, sessionId) : [];
  const fromTurn = agents.filter(
    (agent) => isActiveAgentStatus(agent.status) && spawned.has(agent.childSessionId)
  );
  const working = [...new Set([...underChat, ...fromTurn])];
  const busy = new Set(working.map((agent) => agent.childSessionId));
  const finished = agents
    .filter(
      (agent) =>
        isTerminalAgentStatus(agent.status) &&
        spawned.has(agent.childSessionId) &&
        !busy.has(agent.childSessionId)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return { working, finished };
}

export function helperRefreshKey(agent: BackgroundAgent): string {
  return `${agent.updatedAt}:${agent.latestEventSequence ?? ""}`;
}
