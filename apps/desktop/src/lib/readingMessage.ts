import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { endsReadingMessage } from "@arden-hq/protocol/chat";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";

export function nextReadingRunId({
  current,
  currentRunId,
  event
}: {
  current: string | undefined;
  currentRunId: string | undefined;
  event: FramedChatProjectionEvent;
}): string | undefined {
  if (event.replay) return current;
  if (event.type === SERVER_EVENT_TYPE.inputTaken) {
    return event.run_id === currentRunId ? event.run_id : current;
  }
  if ("run_id" in event && typeof event.run_id === "string" && event.run_id !== current)
    return current;
  if (event.type === SERVER_EVENT_TYPE.RUN_STARTED || endsReadingMessage(event)) return undefined;
  return current;
}
