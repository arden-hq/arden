import { isAskCall, isPublicActivityTool } from "@arden-hq/protocol/views";
import { activityItemStatus, isAgent } from "@/domain/activity/agent";
import { isConversationItem } from "@/domain/activity/trace";
import { agentsWorkingFor } from "@/stores/background-agent-domain";
import { isActiveAgentStatus, isTerminalAgentStatus } from "@/domain/run/agentStatus";
import type { ActivityItem, BackgroundAgent } from "@/stores/types";

/** Steps the first view shows before the rest fold behind a count. */
export const WORK_PEEK_SHOWN = 3;

export type StepState = "running" | "waiting" | "failed" | "done";

export function stepState(item: ActivityItem): StepState {
  if (item.error === true) return "failed";
  const status = item.outcome?.status;
  if (status === "failed" || status === "denied") return "failed";
  if (activityItemStatus(item) !== "ongoing") return "done";
  return item.waiting === true || isAskCall(item.kind) ? "waiting" : "running";
}

/** False for a step the model provider ran itself (its web search): the engine keeps no result
 *  text for it, so `/session/tool-call` answers 404. Its sources are all there is to show. */
export function hasStoredResult(item: ActivityItem): boolean {
  return item.toolExecution !== "provider";
}

/** True for a tool whose calls the owner reads as work, told by its name alone. `display` is
 *  the tool catalog lookup, passed in so this file stays free of the store and runs without a DOM. */
export function isPeekTool(
  name: string,
  display: (name: string) => { trail?: string; row?: string },
  presentation?: ActivityItem["presentation"]
): boolean {
  if (!isPublicActivityTool({ name, presentation })) return false;
  const shown = display(name.toLowerCase());
  // Skill loads are 9% of calls in owner-started chats and say nothing to the owner (D-07).
  return shown.trail === undefined && shown.row !== "skill";
}

/** True for a step the owner reads as work. */
export function isPeekStep(
  item: ActivityItem,
  display: (name: string) => { trail?: string; row?: string }
): boolean {
  if (isAgent(item) || isConversationItem(item)) return false;
  return isPeekTool(item.kind, display, item.presentation);
}

/** True for a helper a workflow step started. The engine names such a helper's parent call
 *  after the step's own call id, followed by `:` and the helper's place in the workflow. */
export function startedByStep(
  agent: Pick<BackgroundAgent, "parentToolCallId">,
  step: Pick<ActivityItem, "id" | "toolCallId">
): boolean {
  return agent.parentToolCallId?.startsWith(`${step.toolCallId ?? step.id}:`) === true;
}

/** The newest `cap` items stay; `first` is the index of the first one shown. */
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
    (agent) =>
      isActiveAgentStatus(agent.status) &&
      agent.childSessionId !== undefined &&
      spawned.has(agent.childSessionId)
  );
  const working = [...new Set([...underChat, ...fromTurn])];
  const busy = new Set(working.flatMap((agent) => agent.childSessionId ?? []));
  const finished = agents
    .filter(
      (agent) =>
        isTerminalAgentStatus(agent.status) &&
        agent.childSessionId !== undefined &&
        spawned.has(agent.childSessionId) &&
        !busy.has(agent.childSessionId)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return { working, finished };
}

export function helperRefreshKey(agent: BackgroundAgent): string {
  return `${agent.updatedAt}:${agent.latestEventSequence ?? ""}`;
}
