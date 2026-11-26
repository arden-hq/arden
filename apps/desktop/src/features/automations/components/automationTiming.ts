import { formatRelativeFromNow } from "@/lib/format/format";
import {
  AUTOMATION_STATE_WORDS,
  automationState,
  type Automation
} from "@arden-hq/protocol/automations";
import { countOf } from "@arden-hq/std/count";
import { AUTOMATION_STATE } from "@/lib/protocolValues/automations";

export function automationTimingStatus(
  automation: Automation,
  trigger: string,
  planResumes?: string | undefined
): string {
  if (automation.pending_approvals !== null) {
    const count = automation.pending_approvals.count;
    return `${countOf(count, "request")} to review`;
  }
  const state = automationState(automation);
  if (state === AUTOMATION_STATE.askingConnection || state === AUTOMATION_STATE.askingApproval)
    return AUTOMATION_STATE_WORDS[state];
  if (automation.enabled && planResumes !== undefined)
    return `paused on your plan limit, resumes ${planResumes}`;
  if (!automation.enabled && automation.running_since !== null) {
    return "future runs paused, current run continues";
  }
  if (!automation.enabled) return "paused, no future runs scheduled";
  if (automation.running_since !== null) return "running now, Pause affects future runs";
  if (automation.next_run_at !== null) {
    return `${trigger}, next run ${formatRelativeFromNow(automation.next_run_at)}`;
  }
  return `${trigger}, waiting for its trigger`;
}
