import { ROLE } from "@arden-hq/std/message-vocabulary";
import { historyCallResultEvent } from "@/stores/transcript-ui-event";
import {
  ACTIVE_WORK,
  TOOL_CALL_RESULT,
  TOOL_CALL_STATUS,
  TOOL_DURATION,
  type HistoryMessage,
  type ToolCallStatus,
  type ToolData
} from "@arden-hq/protocol/chat";
import type { ToolResultEvent } from "@/stores/tool-result-event";
import type { HistoryResponse } from "@/api/chat";
import { HISTORY_TOOL_CALL_EXECUTION } from "@/lib/protocolValues/chat";

export const RETAINED_HISTORY_MODE = { prepend: "prepend", append: "append" } as const;
export type RetainedHistoryMode =
  (typeof RETAINED_HISTORY_MODE)[keyof typeof RETAINED_HISTORY_MODE];

export interface RetainedHistoryPage {
  readonly history: HistoryResponse;
  readonly mode: RetainedHistoryMode;
}

interface RetainedHistoryContext {
  readonly sessionId: string;
  readonly visit: number;
  readonly pages: ReadonlyArray<RetainedHistoryPage>;
}

let retained: RetainedHistoryContext | null = null;

export function retainHistoryPage({
  sessionId,
  visit,
  page,
  replace
}: {
  readonly sessionId: string;
  readonly visit: number;
  readonly page: RetainedHistoryPage;
  readonly replace: boolean;
}): void {
  if (replace || retained?.sessionId !== sessionId || retained.visit !== visit) {
    retained = { sessionId, visit, pages: [page] };
    return;
  }
  retained = { ...retained, pages: [...retained.pages, page] };
}

export function retainedHistoryPages({
  sessionId,
  visit
}: {
  readonly sessionId: string;
  readonly visit: number;
}): ReadonlyArray<RetainedHistoryPage> {
  if (retained?.sessionId !== sessionId || retained.visit !== visit) return [];
  return retained.pages;
}

export function clearRetainedHistoryContext(): void {
  retained = null;
}

export function rebaseRetainedHistoryResults({
  sessionId,
  visit,
  history,
  liveResults
}: {
  readonly sessionId: string;
  readonly visit: number;
  readonly history: HistoryResponse | null;
  readonly liveResults: readonly ToolResultEvent[];
}): void {
  if (retained?.sessionId !== sessionId || retained.visit !== visit) return;
  interface Result {
    readonly content: string;
    readonly data: ToolData;
    readonly status: ToolCallStatus;
  }
  const results = new Map<string, Result>();
  const fromRow = (row: Extract<HistoryMessage, { role: typeof ROLE.tool }>): Result => ({
    content: row.content,
    data: row.data,
    status: row.status
  });
  const fromEvent = (event: ToolResultEvent): Result => ({
    content: event.content === "" ? event.preview : event.content,
    data: event.data,
    status: {
      kind: TOOL_CALL_STATUS.settled,
      is_error: event.is_error,
      retry: event.retry,
      duration:
        event.duration_ms > 0
          ? { kind: TOOL_DURATION.timed, ms: event.duration_ms }
          : { kind: TOOL_DURATION.untimed }
    }
  });
  const messages =
    history === null
      ? []
      : [
          ...history.messages,
          ...(history.active_work_tail.kind === ACTIVE_WORK.running
            ? history.active_work_tail.work.messages
            : [])
        ];
  const rows = new Map<string, Extract<HistoryMessage, { role: typeof ROLE.tool }>>();
  for (const message of messages) {
    if (message.role === ROLE.tool) {
      rows.set(message.tool_call_id, message);
      results.set(message.tool_call_id, fromRow(message));
    }
  }
  for (const message of messages) {
    if (message.role !== ROLE.assistant) continue;
    for (const call of message.tool_calls) {
      if (call.execution === HISTORY_TOOL_CALL_EXECUTION.provider) continue;
      const event = historyCallResultEvent({
        call,
        result: rows.get(call.id) ?? null,
        frame: { session_id: sessionId, seq: message.seq, timestamp: 0, replay: true }
      });
      if (event !== undefined) results.set(call.id, fromEvent(event));
    }
  }
  for (const event of liveResults) {
    if (event.execution === HISTORY_TOOL_CALL_EXECUTION.provider) continue;
    results.set(event.tool_call_id, fromEvent(event));
  }
  retained = {
    ...retained,
    pages: retained.pages.map((page) => ({
      ...page,
      history: {
        ...page.history,
        messages: page.history.messages.map((message): HistoryMessage => {
          if (message.role === ROLE.tool) {
            const result = results.get(message.tool_call_id);
            return result === undefined ? message : { ...message, ...result };
          }
          if (message.role !== ROLE.assistant) return message;
          return {
            ...message,
            tool_calls: message.tool_calls.map((call) => {
              const result = results.get(call.id);
              if (result === undefined || call.execution === HISTORY_TOOL_CALL_EXECUTION.provider)
                return call;
              return {
                ...call,
                result: { kind: TOOL_CALL_RESULT.shown, text: result.content },
                data: result.data,
                status: result.status
              };
            })
          };
        })
      }
    }))
  };
}
