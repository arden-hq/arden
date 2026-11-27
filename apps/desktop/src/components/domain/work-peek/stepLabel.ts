import { operationLabel } from "@/domain/activity/operationLabel";
import { stepState } from "@/domain/work/workPeek";
import type { ActivityItem } from "@/stores/activity-types";

export function stepLabel(item: ActivityItem): string {
  const state = stepState(item);
  const title = item.displayTitle?.trim();
  if ((state === "running" || state === "waiting") && title !== undefined && title !== "")
    return title;
  const { verb, subject } = operationLabel(item);
  return subject === null ? verb : `${verb} ${subject.value}`;
}
