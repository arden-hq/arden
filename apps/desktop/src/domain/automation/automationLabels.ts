import { NEXT_RUN_KIND } from "@/domain/automation/automationKinds";
import { AUTOMATION_STATE_WORDS, automationState } from "@arden-hq/protocol/automations";
import type { Automation } from "@/api/types";
import { formatTrigger } from "@/domain/automation/agentRun";
import { formatRelativeFromNow } from "@/lib/format/format";
import { AUTOMATION_STATE } from "@/lib/protocolValues/automations";

export function automationStatusWord(automation: Automation): string {
  const state = automationState(automation);
  const resting =
    state !== AUTOMATION_STATE.askingConnection &&
    state !== AUTOMATION_STATE.askingApproval &&
    state !== AUTOMATION_STATE.running;
  if (resting && !automation.enabled) return "paused";
  return AUTOMATION_STATE_WORDS[state];
}

export function automationScheduleLabel(automation: Automation): string {
  const trigger = automation.triggers[0];
  if (trigger) return automation.triggers.map((t) => formatTrigger(t)).join(", ");
  if (automation.next_run.kind === NEXT_RUN_KIND.scheduled)
    return `next ${formatRelativeFromNow(automation.next_run.at)}`;
  return "No trigger";
}
