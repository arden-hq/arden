import { UI_ROLE } from "@/stores/message-types";
import { isTerminalAgentStatus, type TerminalAgentStatus } from "@/domain/run/agentStatus";
import { isAgent } from "@/domain/activity/agent";
import { findBackgroundAgentForActivityItem } from "@/stores/background-agent-domain";
import {
  type ActivityItem,
  type BackgroundAgent,
  ACTIVITY_ITEM_TASK_STATUS,
  BACKGROUND_AGENT_STATUS
} from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";

function terminalTaskStatus(status: BackgroundAgent["status"]): TerminalAgentStatus | null {
  return isTerminalAgentStatus(status) ? status : null;
}

export function syncTranscriptAgentsFromRoster(
  messages: ReadonlyMap<string, UiMessage>,
  rows: Record<string, BackgroundAgent>,
  sessionId: string | null
): { messages: Map<string, UiMessage>; changed: string[] } | null {
  if (!sessionId) return null;

  let next: Map<string, UiMessage> | null = null;
  const changed: string[] = [];
  for (const [messageId, message] of messages) {
    if (message.role !== UI_ROLE.activity) continue;
    let items: ActivityItem[] | null = null;
    for (const [index, item] of message.activity.items.entries()) {
      if (!isAgent(item)) continue;
      const agent = findBackgroundAgentForActivityItem(rows, item, sessionId);
      if (!agent) continue;
      const terminal = terminalTaskStatus(agent.status);
      if (!terminal || item.taskStatus === terminal) continue;
      if (
        item.taskStatus &&
        item.taskStatus !== ACTIVITY_ITEM_TASK_STATUS.running &&
        terminal === BACKGROUND_AGENT_STATUS.interrupted
      )
        continue;
      items = items ?? message.activity.items.slice();
      items[index] = {
        ...item,
        taskStatus: terminal,
        status: "executed"
      };
    }
    if (!items) continue;
    next = next ?? new Map(messages);
    changed.push(messageId);
    next.set(messageId, {
      ...message,
      activity: { ...message.activity, items }
    });
  }
  return next === null ? null : { messages: next, changed };
}
