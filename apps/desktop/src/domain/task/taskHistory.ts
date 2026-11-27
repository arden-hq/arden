import type { SpaceTask, SpaceTaskEvent } from "@arden-hq/protocol/spaces/work";

const RESTATED_EVENT_TEXT: ReadonlyMap<string, string> = new Map([
  ["scheduled", "Next check rescheduled."],
  ["updated", "Task updated."]
]);

export function taskHistoryText(event: SpaceTaskEvent, task: SpaceTask): string {
  if (event.content.kind === "summary" && event.content.text === task.text) {
    const restated = RESTATED_EVENT_TEXT.get(event.event_type);
    if (restated !== undefined) return restated;
  }
  return event.content.text;
}
