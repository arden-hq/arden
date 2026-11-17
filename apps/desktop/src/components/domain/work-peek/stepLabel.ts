import { operationLabel } from "@/domain/activity/operationLabel";
import type { ActivityItem } from "@/stores/types";

/** The step's own words: its title when it has one, else the verb and what it acts on. */
export function stepLabel(item: ActivityItem): string {
  const title = item.displayTitle?.trim();
  if (title !== undefined && title !== "") return title;
  const { verb, subject } = operationLabel(item);
  return subject === null ? verb : `${verb} ${subject.value}`;
}
