import { ROLE } from "@arden-hq/std/message-vocabulary";
import { todoRow } from "@/stores/ui-message";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { TODO_EXPLANATION } from "@arden-hq/protocol/sessions/todos";
import {
  GMAIL_SEND,
  TOOL_CALL_RESULT,
  TOOL_CALL_STATUS,
  TOOL_DATA,
  TOOL_DURATION,
  TOOL_KIND,
  TOOL_RETRY,
  type HistoryMessage,
  type HistoryToolCall
} from "@arden-hq/protocol/chat";
import type { ChatEventFrame } from "@arden-hq/protocol";
import { toolDataOf, toolResultOf } from "@/stores/tool-result-event";
import { normalizeSourceRefs, sourceRefsFromToolResultData } from "@/stores/sourceRefs";
import { decodeToolResultExtensions } from "@/stores/tool-result-extensions";
import type { ToolResultEvent } from "@/stores/tool-result-event";
import { semanticKindOf } from "@/stores/activity-item";
import { normalizeTodoItems } from "@/stores/transcript-projection-helpers";
import type { ActivityItemPatch } from "@/stores/activity-types";
import type { TodoMessage } from "@/stores/message-types";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { HISTORY_TOOL_CALL_EXECUTION, TOOL_CALL_RESULT_KIND } from "@/lib/protocolValues/chat";

type ProjectableEvent = Extract<
  FramedChatProjectionEvent,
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
          id: `todo:${event.tool_call_id}`,
          content: "",
          todo: {
            items: normalizeTodoItems(event.items),
            explanation:
              event.explanation.kind === TODO_EXPLANATION.given ? event.explanation.text : null
          },
          suppressEntryMotion: event.replay
        })
      );
      return;
  }
}

function activityToolId(toolCallId: string, execution: unknown): string {
  return execution === HISTORY_TOOL_CALL_EXECUTION.provider ? `provider:${toolCallId}` : toolCallId;
}

export function toolResultPatchFrom(wire: ToolResultEvent): ActivityItemPatch {
  const event = toolResultOf(wire);
  const patch: ActivityItemPatch = {
    result: event.content === "" ? event.preview : event.content,
    ...(event.preview === "" ? {} : { preview: event.preview }),
    status: "executed",
    liveOutput: null,
    liveOutputTruncated: null
  };
  const sourceRefs = normalizeSourceRefs(event.source_refs);
  if (sourceRefs.length > 0) patch.sourceRefs = sourceRefs;
  const semanticKind = semanticKindOf(event.kind, event.name);
  if (semanticKind) patch.semanticKind = semanticKind;
  if (event.display_name && event.kind === TOOL_CALL_RESULT_KIND.tool)
    patch.displayName = event.display_name;
  if (event.is_error) patch.error = true;
  if (event.retry !== TOOL_RETRY.unstated) patch.retryable = event.retry === TOOL_RETRY.retryable;
  if (event.duration_ms > 0) patch.durationMs = event.duration_ms;

  const extensions = decodeToolResultExtensions(wire);
  Object.assign(patch, extensions.fields);
  if (extensions.semanticKind !== undefined) patch.semanticKind = extensions.semanticKind;
  return patch;
}

type HistoryToolRow = Extract<HistoryMessage, { role: typeof ROLE.tool }>;

export function historyToolResultEvent({
  toolCallId,
  name,
  call,
  row,
  frame
}: {
  readonly toolCallId: string;
  readonly name: string;
  readonly call: HistoryToolCall | null;
  readonly row: HistoryToolRow | null;
  readonly frame: ChatEventFrame;
}): ToolResultEvent | undefined {
  const shown = call?.result.kind === TOOL_CALL_RESULT.shown ? call.result.text : undefined;
  const content = row?.content ?? shown;
  const data = row?.data ?? call?.data ?? { kind: TOOL_DATA.none };
  if (content === undefined && data.kind === TOOL_DATA.none) return undefined;
  const callStatus = call?.status.kind === TOOL_CALL_STATUS.settled ? call.status : undefined;
  const settled = row?.status.kind === TOOL_CALL_STATUS.settled ? row.status : callStatus;
  const duration =
    callStatus?.duration.kind === TOOL_DURATION.timed ? callStatus.duration : settled?.duration;
  return {
    type: "TOOL_CALL_RESULT",
    tool_call_id: toolCallId,
    name,
    execution: call?.execution ?? HISTORY_TOOL_CALL_EXECUTION.runtime,
    content: content ?? "",
    preview: "",
    display_name: call?.display_name ?? name,
    kind: call?.kind ?? TOOL_KIND.tool,
    is_error: settled?.is_error ?? false,
    retry: settled?.retry ?? TOOL_RETRY.unstated,
    duration_ms: duration?.kind === TOOL_DURATION.timed ? duration.ms : 0,
    data,
    source_refs: sourceRefsFromToolResultData(toolDataOf(data)),
    gmail_send: call?.gmail_send ?? { kind: GMAIL_SEND.unconfirmed },
    ...frame
  };
}

export function historyCallResultEvent({
  call,
  result,
  frame
}: {
  readonly call: HistoryToolCall;
  readonly result: HistoryToolRow | null;
  readonly frame: ChatEventFrame;
}): ToolResultEvent | undefined {
  return historyToolResultEvent({
    toolCallId: call.id,
    name: call.name,
    call,
    row: call.execution === HISTORY_TOOL_CALL_EXECUTION.provider ? null : result,
    frame
  });
}
