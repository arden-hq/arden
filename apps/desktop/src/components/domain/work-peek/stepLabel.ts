import { operationLabel } from "@/domain/activity/operationLabel";
import { stepState } from "@/domain/work/workPeek";
import type { ActivityItem } from "@/stores/activity-types";

/** The step's words. While it runs: its own title ("Checking the calendar"). Once it is over:
 *  the verb and what it acted on ("Read the calendar"), as the chat's rows say it, so a
 *  finished step never reads as one still going. */
export function stepLabel(item: ActivityItem): string {
  const state = stepState(item);
  const title = item.displayTitle?.trim();
  if ((state === "running" || state === "waiting") && title !== undefined && title !== "")
    return title;
  const { verb, subject } = operationLabel(item);
  return subject === null ? verb : `${verb} ${subject.value}`;
}
