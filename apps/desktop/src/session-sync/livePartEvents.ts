import type { ChatEventFrame, FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  messageEnd,
  TOOL_ICON,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_SOURCE,
  TOOL_TITLE,
  toolKindOf,
  type ToolPresentation
} from "@arden-hq/protocol/chat";
import {
  type SessionLivePart,
  SESSION_LIVE_PART_KIND,
  SESSION_LIVE_PART_STATUS
} from "@/session-sync/documentTypes";
import { activityItemsOf } from "@/stores/activity-item";
import type { TranscriptProjectionTarget } from "@/stores/transcript-projection-types";
import { HISTORY_TOOL_CALL_EXECUTION } from "@/lib/protocolValues/chat";

export function livePartEvents(
  part: SessionLivePart,
  target: TranscriptProjectionTarget,
  frame: ChatEventFrame
): ReadonlyArray<FramedChatProjectionEvent> {
  switch (part.kind) {
    case SESSION_LIVE_PART_KIND.text:
      return [
        {
          type: "TEXT_MESSAGE_START",
          message_id: part.messageId,
          record: { kind: "unowned" },
          ...frame,
          timestamp: part.startedAt
        },
        {
          type: "TEXT_MESSAGE_END",
          message_id: part.messageId,
          ...messageEnd(part.content),
          ...frame,
          ...(part.endedAt === undefined ? {} : { timestamp: part.endedAt })
        },
        ...(part.phase === undefined
          ? []
          : [
              {
                type: "TEXT_MESSAGE_PHASE" as const,
                message_id: part.messageId,
                phase: part.phase,
                ...frame
              }
            ])
      ];
    case SESSION_LIVE_PART_KIND.reasoning:
      return [
        {
          type: "REASONING_MESSAGE_END",
          message_id: part.messageId,
          ...messageEnd(part.content),
          ...frame
        }
      ];
    case SESSION_LIVE_PART_KIND.tool: {
      const id =
        part.execution === HISTORY_TOOL_CALL_EXECUTION.provider
          ? `provider:${part.toolCallId}`
          : part.toolCallId;
      const owner = target.activityItemIndex.get(id);
      const existing =
        owner === undefined
          ? undefined
          : activityItemsOf(target.messages.get(owner)).find((item) => item.id === id);
      const name = part.name ?? existing?.kind;
      if (name === undefined) return [];
      const start = part.startEvent;
      const displayName = part.displayName ?? existing?.displayName ?? name;
      const displayTitle = part.displayTitle ?? existing?.displayTitle ?? undefined;
      const kind = toolKindOf(part.semanticKind ?? existing?.semanticKind);
      const presentation: ToolPresentation =
        start?.presentation ?? existing?.presentation ?? TOOL_PRESENTATION.work;
      const parentId = existing?.parentToolId ?? undefined;
      const icon = existing?.icon ?? undefined;
      const noun = existing?.noun ?? undefined;
      const source = existing?.source ?? undefined;
      const toolFrame = {
        ...frame,
        ...(start === undefined ? {} : { seq: start.seq, timestamp: start.timestamp }),
        ...(start === undefined && existing?.startedAt != null
          ? { timestamp: existing.startedAt }
          : {})
      };
      const events: FramedChatProjectionEvent[] = [
        start !== undefined
          ? { ...start, ...toolFrame, display_name: displayName, kind }
          : {
              type: "TOOL_CALL_START",
              tool_call_id: part.toolCallId,
              tool_call_name: name,
              execution: part.execution,
              parent:
                parentId === undefined
                  ? { kind: TOOL_PARENT.root }
                  : { kind: TOOL_PARENT.child, parent_id: parentId },
              display_name: displayName,
              title:
                displayTitle === undefined
                  ? { kind: TOOL_TITLE.untitled }
                  : { kind: TOOL_TITLE.titled, text: displayTitle },
              kind,
              icon:
                icon === undefined
                  ? { kind: TOOL_ICON.plain }
                  : { kind: TOOL_ICON.icon, name: icon },
              noun:
                noun === undefined
                  ? { kind: TOOL_NOUN.unnamed }
                  : { kind: TOOL_NOUN.noun, text: noun },
              source:
                source === undefined
                  ? { kind: TOOL_SOURCE.unsourced }
                  : { kind: TOOL_SOURCE.source, name: source },
              presentation,
              ...toolFrame
            },
        {
          type: "TOOL_CALL_ARGS",
          tool_call_id: part.toolCallId,
          execution: part.execution,
          delta:
            start === undefined && part.arguments.length === 0
              ? (existing?.args ?? "")
              : part.arguments,
          ...frame
        }
      ];
      if (part.liveOutput.length > 0)
        events.push({
          type: "TOOL_CALL_OUTPUT_DELTA",
          tool_call_id: part.toolCallId,
          execution: part.execution,
          delta: part.liveOutput,
          stream: "stdout",
          ...frame
        });
      if (part.progressEvent !== undefined) events.push(part.progressEvent);
      if (part.status !== SESSION_LIVE_PART_STATUS.running)
        events.push({
          type: "TOOL_CALL_END",
          tool_call_id: part.toolCallId,
          execution: part.execution,
          ...frame
        });
      if (part.status === SESSION_LIVE_PART_STATUS.waiting)
        events.push({
          type: "TOOL_CALL_WAITING",
          tool_call_id: part.toolCallId,
          execution: part.execution,
          ...frame
        });
      if (part.result !== undefined) events.push(part.result);
      return events;
    }
  }
}
