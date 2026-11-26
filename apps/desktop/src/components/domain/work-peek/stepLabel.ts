import { operationLabel } from "@/domain/activity/operationLabel";
import { stepState, STEP_STATE } from "@/domain/work/workPeek";
import type { ActivityItem } from "@/stores/activity-types";

export function stepLabel(item: ActivityItem): string {
  const state = stepState(item);
  const title = item.displayTitle?.trim();
  if (
    (state === STEP_STATE.running || state === STEP_STATE.waiting) &&
    title !== undefined &&
    title !== ""
  )
    return title;
  const { verb, subject } = operationLabel(item);
  return subject === null ? verb : `${verb} ${subject.value}`;
}
