import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { TOOL_DATA, type ToolData } from "@arden-hq/protocol/chat";

export type ToolResultEvent = Extract<
  FramedChatProjectionEvent,
  { readonly type: "TOOL_CALL_RESULT" }
>;

export interface ToolResult {
  readonly tool_call_id: string;
  readonly name: string;
  readonly content: string;
  readonly preview: string;
  readonly display_name: string;
  readonly kind: ToolResultEvent["kind"];
  readonly is_error: boolean;
  readonly retry: ToolResultEvent["retry"];
  readonly duration_ms: number;
  readonly data: ToolData;
  readonly source_refs: ReadonlyArray<unknown>;
  readonly gmail_send: ToolResultEvent["gmail_send"];
  readonly execution: ToolResultEvent["execution"];
  readonly replay: boolean;
  readonly session_id: string;
}

export function toolDataOf(data: ToolData): Readonly<Record<string, unknown>> | undefined {
  return data.kind === TOOL_DATA.attached ? data.value : undefined;
}

export function toolResultOf(event: ToolResultEvent): ToolResult {
  return {
    tool_call_id: event.tool_call_id,
    name: event.name,
    content: event.content,
    preview: event.preview,
    display_name: event.display_name,
    kind: event.kind,
    is_error: event.is_error,
    retry: event.retry,
    duration_ms: event.duration_ms,
    data: event.data,
    source_refs: event.source_refs,
    gmail_send: event.gmail_send,
    execution: event.execution,
    replay: event.replay,
    session_id: event.session_id
  };
}
