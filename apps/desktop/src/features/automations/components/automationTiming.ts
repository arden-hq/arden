import { formatRelativeFromNow } from "@/lib/format/format";
import {
  AUTOMATION_STATE_WORDS,
  automationState,
  type Automation
} from "@arden-hq/protocol/automations";
import { nextRunAt, runningSince } from "@/domain/automation/automationFacts";
import { countOf } from "@arden-hq/std/count";

export function automationTimingStatus(
  automation: Automation,
  trigger: string,
  planResumes?: string | undefined
): string {
  if (automation.pending_approvals.kind === "pending") {
    return `${countOf(automation.pending_approvals.count, "request")} to review`;
  }
  const state = automationState(automation);
  if (state === "asking_connection" || state === "asking_approval")
    return AUTOMATION_STATE_WORDS[state];
  if (automation.enabled && planResumes !== undefined)
    return `paused on your plan limit, resumes ${planResumes}`;
  if (!automation.enabled && runningSince(automation) !== null) {
    return "future runs paused, current run continues";
  }
  if (!automation.enabled) return "paused, no future runs scheduled";
  if (runningSince(automation) !== null) return "running now, Pause affects future runs";
  const next = nextRunAt(automation);
  if (next !== null) {
    return `${trigger}, next run ${formatRelativeFromNow(next)}`;
  }
  return `${trigger}, waiting for its trigger`;
}
