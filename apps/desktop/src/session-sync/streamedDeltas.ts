import type { ServerEvent } from "@arden-hq/protocol";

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
    case "TEXT_MESSAGE_CONTENT":
    case "REASONING_MESSAGE_CONTENT":
      return last.type === next.type && last.message_id === next.message_id
        ? { ...last, delta: last.delta + next.delta }
        : undefined;
    case "TOOL_CALL_ARGS":
      return last.type === next.type &&
        last.tool_call_id === next.tool_call_id &&
        last.execution === next.execution
        ? { ...last, delta: last.delta + next.delta }
        : undefined;
    case "TOOL_CALL_OUTPUT_DELTA":
      return last.type === next.type &&
        next.stream === "stdout" &&
        last.stream === "stdout" &&
        last.tool_call_id === next.tool_call_id &&
        last.execution === next.execution
        ? { ...last, delta: last.delta + next.delta }
        : undefined;
    case "TOOL_CALL_PROGRESS":
      return undefined;
  }
}
