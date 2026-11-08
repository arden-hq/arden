import type { SpaceTask, SpaceTaskEvent } from "@arden-hq/protocol/spaces/work";

export function taskHistoryText(event: SpaceTaskEvent, task: SpaceTask): string {
  if (event.content.kind === "summary" && event.content.text === task.text) {
    if (event.event_type === "scheduled") return "Next check rescheduled.";
    if (event.event_type === "updated") return "Task updated.";
  }
  return event.content.text;
}
