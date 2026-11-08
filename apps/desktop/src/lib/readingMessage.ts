import type { ServerEvent } from "@arden-hq/protocol";
import { endsReadingMessage } from "@arden-hq/protocol/chat";

export function nextReadingRunId({
  current,
  currentRunId,
  event
}: {
  current: string | undefined;
  currentRunId: string | undefined;
  event: ServerEvent;
}): string | undefined {
  if (event.replay) return current;
  if (event.type === "input_taken") {
    return event.run_id === currentRunId ? event.run_id : current;
  }
  if (typeof event.run_id === "string" && event.run_id !== current) return current;
  if (event.type === "RUN_STARTED" || endsReadingMessage(event)) return undefined;
  return current;
}
