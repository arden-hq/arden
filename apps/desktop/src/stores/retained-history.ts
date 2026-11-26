import { ROLE } from "@arden-hq/std/message-vocabulary";
import { historyCallResultEvent } from "@/stores/transcript-ui-event";
import type { HistoryMessage, HistoryToolCall } from "@arden-hq/protocol/chat";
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
  type Result = Pick<HistoryToolCall, "data" | "is_error" | "retryable" | "outcome"> & {
    readonly content: string;
  };
  const results = new Map<string, Result>();
  const payload = (
    source:
      | Result
      | (Pick<ToolResultEvent, "data" | "is_error" | "retryable" | "outcome"> & {
          readonly content: string;
        })
  ): Result => ({
    content: source.content,
    ...(source.data === undefined ? {} : { data: source.data }),
    ...(source.is_error === undefined ? {} : { is_error: source.is_error }),
    ...(source.retryable === undefined ? {} : { retryable: source.retryable }),
    ...(source.outcome == null ? {} : { outcome: source.outcome })
  });
  const messages =
    history === null ? [] : [...history.messages, ...(history.active_work_tail?.messages ?? [])];
  const rows = new Map<string, Extract<HistoryMessage, { role: typeof ROLE.tool }>>();
  for (const message of messages) {
    if (message.role === ROLE.tool && message.tool_call_id !== undefined) {
      rows.set(message.tool_call_id, message);
      results.set(message.tool_call_id, payload(message));
    }
  }
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      if (call.execution === HISTORY_TOOL_CALL_EXECUTION.provider) continue;
      const event = historyCallResultEvent({ call, result: rows.get(call.id) ?? null });
      if (event !== undefined)
        results.set(call.id, payload({ ...event, content: event.content ?? "" }));
    }
  }
  for (const event of liveResults) {
    if (event.execution === HISTORY_TOOL_CALL_EXECUTION.provider) continue;
    results.set(
      event.tool_call_id,
      payload({ ...event, content: event.content ?? event.preview ?? "" })
    );
  }
  retained = {
    ...retained,
    pages: retained.pages.map((page) => ({
      ...page,
      history: {
        ...page.history,
        messages: page.history.messages.map((message): HistoryMessage => {
          if (message.role === ROLE.tool && message.tool_call_id !== undefined) {
            const result = results.get(message.tool_call_id);
            if (result === undefined) return message;
            const {
              data: _data,
              is_error: _error,
              retryable: _retryable,
              outcome: _outcome,
              ...base
            } = message;
            return { ...base, ...result };
          }
          if (message.tool_calls === undefined) return message;
          return {
            ...message,
            tool_calls: message.tool_calls.map((call) => {
              const result = results.get(call.id);
              if (result === undefined || call.execution === HISTORY_TOOL_CALL_EXECUTION.provider)
                return call;
              const {
                data: _data,
                result: _result,
                is_error: _error,
                retryable: _retryable,
                outcome: _outcome,
                ...base
              } = call;
              const { content, ...fields } = result;
              return { ...base, ...fields, result: content };
            })
          };
        })
      }
    }))
  };
}
