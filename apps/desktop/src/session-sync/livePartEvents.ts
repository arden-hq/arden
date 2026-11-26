import type { ServerEvent } from "@arden-hq/protocol";
import type { SessionLivePart } from "@/session-sync/documentTypes";
import { activityItemsOf } from "@/stores/activity-item";
import type { TranscriptProjectionTarget } from "@/stores/transcript-projection-types";

export function livePartEvents(
  part: SessionLivePart,
  target: TranscriptProjectionTarget
): ReadonlyArray<ServerEvent> {
  switch (part.kind) {
    case "text":
      return [
        { type: "TEXT_MESSAGE_START", message_id: part.messageId, timestamp: part.startedAt },
        {
          type: "TEXT_MESSAGE_END",
          message_id: part.messageId,
          content: part.content,
          ...(part.endedAt === undefined ? {} : { timestamp: part.endedAt })
        },
        ...(part.phase === undefined
          ? []
          : [
              { type: "TEXT_MESSAGE_PHASE" as const, message_id: part.messageId, phase: part.phase }
            ])
      ];
    case "reasoning":
      return [{ type: "REASONING_MESSAGE_END", message_id: part.messageId, content: part.content }];
    case "tool": {
      const id = part.execution === "provider" ? `provider:${part.toolCallId}` : part.toolCallId;
      const owner = target.activityItemIndex.get(id);
      const existing =
        owner === undefined
          ? undefined
          : activityItemsOf(target.messages.get(owner)).find((item) => item.id === id);
      const name = part.name ?? existing?.kind;
      if (name === undefined) return [];
      const start = part.startEvent;
      const displayName = part.displayName ?? existing?.displayName ?? undefined;
      const displayTitle = part.displayTitle ?? existing?.displayTitle ?? undefined;
      const kind = part.semanticKind ?? existing?.semanticKind ?? undefined;
      const presentation = start?.presentation ?? existing?.presentation ?? undefined;
      const parentId = start?.parent_id ?? existing?.parentToolId ?? undefined;
      const timestamp = start?.timestamp ?? existing?.startedAt ?? undefined;
      const seq = start?.seq;
      const icon = start?.icon ?? existing?.icon ?? undefined;
      const noun = start?.noun ?? existing?.noun ?? undefined;
      const source = start?.source ?? existing?.source ?? undefined;
      const events: ServerEvent[] = [
        {
          type: "TOOL_CALL_START",
          tool_call_id: part.toolCallId,
          tool_call_name: name,
          execution: part.execution,
          ...(displayName === undefined ? {} : { display_name: displayName }),
          ...(displayTitle === undefined ? {} : { display_title: displayTitle }),
          ...(kind === undefined ? {} : { kind }),
          ...(presentation === undefined ? {} : { presentation }),
          ...(parentId === undefined ? {} : { parent_id: parentId }),
          ...(timestamp === undefined ? {} : { timestamp }),
          ...(seq === undefined ? {} : { seq }),
          ...(icon === undefined ? {} : { icon }),
          ...(noun === undefined ? {} : { noun }),
          ...(source === undefined ? {} : { source })
        },
        {
          type: "TOOL_CALL_ARGS",
          tool_call_id: part.toolCallId,
          execution: part.execution,
          delta:
            start === undefined && part.arguments.length === 0
              ? (existing?.args ?? "")
              : part.arguments
        }
      ];
      if (part.liveOutput.length > 0)
        events.push({
          type: "TOOL_CALL_OUTPUT_DELTA",
          tool_call_id: part.toolCallId,
          execution: part.execution,
          delta: part.liveOutput,
          stream: "stdout"
        });
      if (part.progressEvent !== undefined) events.push(part.progressEvent);
      if (part.status !== "running")
        events.push({
          type: "TOOL_CALL_END",
          tool_call_id: part.toolCallId,
          execution: part.execution
        });
      if (part.status === "waiting")
        events.push({
          type: "TOOL_CALL_WAITING",
          tool_call_id: part.toolCallId,
          execution: part.execution
        });
      if (part.result !== undefined) events.push(part.result);
      return events;
    }
  }
}
