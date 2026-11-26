import type { ServerEvent } from "@arden-hq/protocol";
import { TOOL_CALL_OUTPUT_STREAM } from "@/lib/protocolValues/chat";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";

const STREAMED_DELTA_TYPES = [
  "TEXT_MESSAGE_CONTENT",
  "REASONING_MESSAGE_CONTENT",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_OUTPUT_DELTA",
  "TOOL_CALL_PROGRESS"
] as const satisfies readonly ServerEvent["type"][];

type StreamedDelta = Extract<ServerEvent, { readonly type: (typeof STREAMED_DELTA_TYPES)[number] }>;

const streamedDeltaTypes: ReadonlySet<ServerEvent["type"]> = new Set(STREAMED_DELTA_TYPES);

export function isStreamedDelta(event: ServerEvent): event is StreamedDelta {
  return streamedDeltaTypes.has(event.type);
}

export function queueStreamedDelta(queue: StreamedDelta[], event: StreamedDelta): void {
  const last = queue.at(-1);
  const joined = last === undefined ? undefined : joinDeltas(last, event);
  if (joined === undefined) queue.push(event);
  else queue[queue.length - 1] = joined;
}

function joinDeltas(last: StreamedDelta, next: StreamedDelta): StreamedDelta | undefined {
  if (last.replay !== next.replay) return undefined;
  switch (next.type) {
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT:
      return last.type === next.type && last.message_id === next.message_id
        ? { ...last, delta: last.delta + next.delta }
        : undefined;
    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS:
      return last.type === next.type &&
        last.tool_call_id === next.tool_call_id &&
        last.execution === next.execution
        ? { ...last, delta: last.delta + next.delta }
        : undefined;
    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA:
      return last.type === next.type &&
        next.stream === TOOL_CALL_OUTPUT_STREAM.stdout &&
        last.stream === TOOL_CALL_OUTPUT_STREAM.stdout &&
        last.tool_call_id === next.tool_call_id &&
        last.execution === next.execution
        ? { ...last, delta: last.delta + next.delta }
        : undefined;
    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS:
      return undefined;
  }
}
