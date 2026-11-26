import { ROLE } from "@arden-hq/std/message-vocabulary";
import { todoRow } from "@/stores/ui-message";
import type { ServerEvent } from "@arden-hq/protocol";
import type { HistoryMessage, HistoryToolCall } from "@arden-hq/protocol/chat";
import { normalizeSourceRefs, sourceRefsFromToolResultData } from "@/stores/sourceRefs";
import { decodeToolResultExtensions } from "@/stores/tool-result-extensions";
import type { ToolResultEvent } from "@/stores/tool-result-event";
import { semanticKindOf } from "@/stores/activity-item";
import { normalizeTodoItems } from "@/stores/transcript-projection-helpers";
import type { ActivityItemPatch } from "@/stores/activity-types";
import type { TodoMessage } from "@/stores/message-types";
import { isRecord } from "@arden-hq/std/json";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { HISTORY_TOOL_CALL_EXECUTION, TOOL_CALL_RESULT_KIND } from "@/lib/protocolValues/chat";

type ProjectableEvent = Extract<
  ServerEvent,
  {
    readonly type: "TOOL_CALL_RESULT" | "todo_updated";
  }
>;

export interface TranscriptUiEventTarget {
  readonly mergeActivityItem: (
    itemIds: ReadonlyArray<string | null | undefined>,
    patch: ActivityItemPatch
  ) => void;
  readonly upsertTodo: (message: TodoMessage) => void;
}

export function applyTranscriptUiEvent(
  target: TranscriptUiEventTarget,
  event: ProjectableEvent
): void {
  switch (event.type) {
    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT:
      target.mergeActivityItem(
        [activityToolId(event.tool_call_id, event.execution)],
        toolResultPatchFrom(event)
      );
      return;
    case SERVER_EVENT_TYPE.todoUpdated:
      target.upsertTodo(
        todoRow({
          id:
            typeof event.tool_call_id === "string" && event.tool_call_id.length > 0
              ? `todo:${event.tool_call_id}`
              : `todo-${event.run_id}`,
          content: "",
          todo: {
            items: normalizeTodoItems(event.items),
            explanation: event.explanation ?? null
          },
          suppressEntryMotion: event.replay === true
        })
      );
      return;
  }
}

function activityToolId(toolCallId: string, execution: unknown): string {
  return execution === HISTORY_TOOL_CALL_EXECUTION.provider ? `provider:${toolCallId}` : toolCallId;
}

export function toolResultPatchFrom(event: ToolResultEvent): ActivityItemPatch {
  const patch: ActivityItemPatch = {
    result: event.content ?? event.preview ?? "",
    ...(event.preview === undefined || event.preview === "" ? {} : { preview: event.preview }),
    status: "executed",
    liveOutput: null,
    liveOutputTruncated: null
  };
  const sourceRefs = normalizeSourceRefs(event.source_refs);
  if (sourceRefs.length > 0) patch.sourceRefs = sourceRefs;
  const semanticKind = semanticKindOf(event.kind, event.name);
  if (semanticKind) patch.semanticKind = semanticKind;
  if (event.display_name && (!event.kind || event.kind === TOOL_CALL_RESULT_KIND.tool))
    patch.displayName = event.display_name;
  if (typeof event.parent_id === "string" && event.parent_id) {
    patch.parentToolId = event.parent_id;
  }
  if (event.is_error) patch.error = true;
  if (event.retryable !== undefined) patch.retryable = event.retryable;
  if (event.outcome) patch.outcome = event.outcome;
  if (typeof event.duration_ms === "number" && event.duration_ms > 0) {
    patch.durationMs = event.duration_ms;
  }

  const extensions = decodeToolResultExtensions(event);
  Object.assign(patch, extensions.fields);
  if (extensions.semanticKind !== undefined) patch.semanticKind = extensions.semanticKind;
  return patch;
}

type HistoryToolRow = Extract<HistoryMessage, { role: typeof ROLE.tool }>;

export function historyToolResultEvent({
  toolCallId,
  name,
  call,
  row
}: {
  readonly toolCallId: string;
  readonly name: string;
  readonly call: HistoryToolCall | null;
  readonly row: HistoryToolRow | null;
}): ToolResultEvent | undefined {
  const content = call?.result ?? row?.content;
  const data = row?.data ?? call?.data;
  if (content === undefined && data === undefined) return undefined;
  const isError = row?.is_error ?? call?.is_error;
  const retryable = row?.retryable === undefined ? call?.retryable : row.retryable;
  const outcome = row?.outcome ?? call?.outcome;
  return {
    type: "TOOL_CALL_RESULT",
    tool_call_id: toolCallId,
    name,
    ...(call === null ? {} : { execution: call.execution ?? "runtime" }),
    ...(content === undefined ? {} : { content }),
    ...(isRecord(data) ? { data } : {}),
    source_refs: sourceRefsFromToolResultData(data),
    ...(isError === undefined ? {} : { is_error: isError }),
    ...(retryable === undefined ? {} : { retryable }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(call?.gmail_send_receipt === undefined
      ? {}
      : { gmail_send_receipt: call.gmail_send_receipt }),
    ...(call?.duration_ms === undefined ? {} : { duration_ms: call.duration_ms }),
    ...(call?.kind === undefined ? {} : { kind: call.kind }),
    ...(call?.display_name === undefined ? {} : { display_name: call.display_name })
  };
}

export function historyCallResultEvent({
  call,
  result
}: {
  readonly call: HistoryToolCall;
  readonly result: HistoryToolRow | null;
}): ToolResultEvent | undefined {
  return historyToolResultEvent({
    toolCallId: call.id,
    name: call.name,
    call,
    row: call.execution === HISTORY_TOOL_CALL_EXECUTION.provider ? null : result
  });
}
