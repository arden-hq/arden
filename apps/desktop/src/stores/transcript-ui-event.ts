import { ROLE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/types";
import type { ServerEvent } from "@arden-hq/protocol";
import type { GmailSendReceipt, HistoryMessage, HistoryToolCall } from "@arden-hq/protocol/chat";
import { normalizeSourceRefs, sourceRefsFromToolResultData } from "@/stores/sourceRefs";
import { decodeToolResultExtensions, type ToolResultEvent } from "@/stores/tool-result-extensions";
import { semanticKindOf } from "@/stores/activity-item";
import { normalizeTodoItems } from "@/stores/transcript-projection-helpers";
import type { ActivityItemPatch, TodoMessage } from "@/stores/types";
import { isRecord } from "@arden-hq/std/json";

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
    case "TOOL_CALL_RESULT":
      target.mergeActivityItem(
        [activityToolId(event.tool_call_id, event.execution)],
        toolResultPatchFrom(event)
      );
      return;
    case "todo_updated":
      target.upsertTodo({
        id:
          typeof event.tool_call_id === "string" && event.tool_call_id.length > 0
            ? `todo:${event.tool_call_id}`
            : `todo-${event.run_id}`,
        role: UI_ROLE.todo,
        content: "",
        todo: {
          items: normalizeTodoItems(event.items),
          explanation: event.explanation ?? null
        },
        suppressEntryMotion: event.replay === true
      });
      return;
  }
}

function activityToolId(toolCallId: string, execution: unknown): string {
  return execution === "provider" ? `provider:${toolCallId}` : toolCallId;
}

export function toolResultPatchFrom(event: ToolResultEvent): ActivityItemPatch {
  const patch: ActivityItemPatch = {
    result: event.content ?? event.preview ?? "",
    // `result` falls back to the short line, so only `preview` tells a short line from full text.
    ...(event.preview === undefined || event.preview === "" ? {} : { preview: event.preview }),
    status: "executed",
    liveOutput: undefined,
    liveOutputTruncated: undefined
  };
  const sourceRefs = normalizeSourceRefs(event.source_refs, event.tool_call_id);
  if (sourceRefs.length > 0) patch.sourceRefs = sourceRefs;
  const semanticKind = semanticKindOf(event.kind, event.name);
  if (semanticKind) patch.semanticKind = semanticKind;
  if (event.display_name && (!event.kind || event.kind === "tool"))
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

export function historyToolResultEvent(source: {
  readonly toolCallId: string;
  readonly name: string;
  readonly execution?: "runtime" | "provider" | undefined;
  readonly content: string | undefined;
  readonly data: unknown;
  readonly isError: boolean | undefined;
  readonly retryable: boolean | null | undefined;
  readonly outcome: ToolResultEvent["outcome"] | undefined;
  readonly gmailSendReceipt?: GmailSendReceipt | undefined;
  readonly durationMs?: number | undefined;
  readonly kind?: string | undefined;
  readonly displayName?: string | undefined;
}): ToolResultEvent {
  return {
    type: "TOOL_CALL_RESULT",
    tool_call_id: source.toolCallId,
    name: source.name,
    ...(source.execution === undefined ? {} : { execution: source.execution }),
    ...(source.content === undefined ? {} : { content: source.content }),
    ...(isRecord(source.data) ? { data: source.data } : {}),
    source_refs: sourceRefsFromToolResultData(source.data, source.toolCallId),
    ...(source.isError === undefined ? {} : { is_error: source.isError }),
    ...(source.retryable === undefined ? {} : { retryable: source.retryable }),
    ...(source.outcome === undefined ? {} : { outcome: source.outcome }),
    ...(source.gmailSendReceipt === undefined
      ? {}
      : { gmail_send_receipt: source.gmailSendReceipt }),
    ...(source.durationMs === undefined ? {} : { duration_ms: source.durationMs }),
    ...(source.kind === undefined ? {} : { kind: source.kind }),
    ...(source.displayName === undefined ? {} : { display_name: source.displayName })
  };
}

export function historyCallResultEvent({
  call,
  result
}: {
  readonly call: HistoryToolCall;
  readonly result: Extract<HistoryMessage, { role: typeof ROLE.tool }> | undefined;
}): ToolResultEvent | undefined {
  const row = call.execution === "provider" ? undefined : result;
  const content = call.result ?? row?.content;
  const data = row?.data ?? call.data;
  if (content === undefined && data === undefined) return undefined;
  return historyToolResultEvent({
    toolCallId: call.id,
    name: call.name,
    execution: call.execution ?? "runtime",
    content,
    data,
    isError: row?.is_error ?? call.is_error,
    retryable: row?.retryable === undefined ? call.retryable : row.retryable,
    outcome: row?.outcome ?? call.outcome,
    gmailSendReceipt: call.gmail_send_receipt,
    durationMs: call.duration_ms,
    kind: call.kind,
    displayName: call.display_name
  });
}
