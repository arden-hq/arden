import { automationState, type Automation } from "@arden-hq/protocol/automations";
import { lastRunAt } from "@/domain/automation/automationFacts";

const UPDATES_SHOWN = 4;

export function automationUpdates(
  automations: readonly Automation[],
  failuresListed: ReadonlySet<string>
): Automation[] {
  return automations
    .filter(
      (automation) =>
        automation.enabled &&
        automationState(automation) === "failed" &&
        !failuresListed.has(automation.task_id)
    )
    .toSorted((left, right) => (lastRunAt(right) ?? "").localeCompare(lastRunAt(left) ?? ""))
    .slice(0, UPDATES_SHOWN);
}
