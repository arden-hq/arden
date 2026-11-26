import type { SpaceTask, SpaceTaskEvent } from "@arden-hq/protocol/spaces/work";
import { SPACE_TASK_EVENT_CONTENT_KIND, SPACE_TASK_EVENT_TYPE } from "@/lib/protocolValues/spaces";

const RESTATED_EVENT_TEXT: ReadonlyMap<string, string> = new Map([
  [SPACE_TASK_EVENT_TYPE.scheduled, "Next check rescheduled."],
  [SPACE_TASK_EVENT_TYPE.updated, "Task updated."]
]);

export function taskHistoryText(event: SpaceTaskEvent, task: SpaceTask): string {
  if (
    event.content.kind === SPACE_TASK_EVENT_CONTENT_KIND.summary &&
    event.content.text === task.text
  ) {
    const restated = RESTATED_EVENT_TEXT.get(event.event_type);
    if (restated !== undefined) return restated;
  }
  return event.content.text;
}
