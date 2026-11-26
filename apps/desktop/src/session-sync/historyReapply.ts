import { ROLE } from "@arden-hq/std/message-vocabulary";
import type { HistoryMessage, HistoryResponse } from "@/api/chat";
import { getState } from "@/stores";
import { activityItemsOf } from "@/stores/activity-item";
import { projectHistoryResponse, type HistoryProjection } from "@/stores/history-response";
import {
  retainedHistoryPages,
  type RetainedHistoryMode,
  RETAINED_HISTORY_MODE
} from "@/stores/retained-history";
import { isTodoToolName } from "@/stores/transcript-projection-helpers";
import { historyToolResultEvent, toolResultPatchFrom } from "@/stores/transcript-ui-event";
import type { ActivityItem } from "@/stores/activity-types";

export function isCurrentHistoryVisit(sessionId: string, visit: number): boolean {
  const state = getState();
  return state.currentSessionId === sessionId && state.sessionView.historyVisit === visit;
}

function applyHistoryToolResults(messages: ReadonlyArray<HistoryMessage>): void {
  const state = getState();
  const todoToolCallIds = new Set<string>();
  for (const msg of messages) {
    if (msg.role !== ROLE.assistant) continue;
    for (const toolCall of msg.tool_calls) {
      if (isTodoToolName(toolCall.name)) todoToolCallIds.add(toolCall.id);
    }
  }
  for (const msg of messages) {
    if (msg.role !== ROLE.tool || !msg.tool_call_id) continue;
    if (todoToolCallIds.has(msg.tool_call_id)) continue;
    const item = activityItemForToolCall(state, msg.tool_call_id);
    if (item === undefined) continue;
    const event = historyToolResultEvent({
      toolCallId: msg.tool_call_id,
      name: item.kind,
      call: null,
      row: msg,
      frame: { session_id: "", seq: msg.seq, timestamp: Date.parse(msg.created_at), replay: true }
    });
    if (event !== undefined) state.mergeActivityItem(msg.tool_call_id, toolResultPatchFrom(event));
  }
}

export function applyRetainedHistoryToolResults({
  sessionId,
  visit
}: {
  readonly sessionId: string;
  readonly visit: number;
}): void {
  applyHistoryToolResults(
    retainedHistoryPages({ sessionId, visit }).flatMap((page) => page.history.messages)
  );
}

function activityItemForToolCall(
  state: ReturnType<typeof getState>,
  toolCallId: string
): ActivityItem | undefined {
  const messageId = state.activityItemIndex.get(toolCallId);
  if (!messageId) return undefined;
  return activityItemsOf(state.messages.get(messageId)).find((item) => item.id === toolCallId);
}

export function applyHistoryPage({
  sessionId,
  visit,
  mode,
  history,
  projection
}: {
  readonly sessionId: string;
  readonly visit: number;
  readonly mode: RetainedHistoryMode;
  readonly history: HistoryResponse;
  readonly projection?: HistoryProjection;
}): void {
  if (!isCurrentHistoryVisit(sessionId, visit)) return;

  const store = getState();
  const { page } = history;
  const { items } = projection ?? projectHistoryResponse(history, false);
  if (mode === RETAINED_HISTORY_MODE.prepend) {
    store.prependHistory(items, page);
  } else if (mode === RETAINED_HISTORY_MODE.append) {
    store.appendHistoryPage(items, page, null);
  }
}

export function reapplyRetainedHistoryContext({
  sessionId,
  visit
}: {
  readonly sessionId: string;
  readonly visit: number;
}): void {
  for (const page of retainedHistoryPages({ sessionId, visit })) {
    applyHistoryPage({ sessionId, visit, mode: page.mode, history: page.history });
  }
  applyRetainedHistoryToolResults({ sessionId, visit });
}
