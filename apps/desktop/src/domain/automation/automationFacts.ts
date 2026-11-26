import {
  ACTIVITY_KIND,
  AUTOMATION_KIND,
  DESCRIPTION_KIND,
  LAST_RESULT_KIND,
  LAST_RUN_KIND,
  MODEL_KIND,
  NEXT_RUN_KIND
} from "@/domain/automation/automationKinds";
import type {
  Automation,
  AutomationDescription,
  AutomationModel,
  AutomationWaitingOn
} from "@arden-hq/protocol/automations";

export function lastRunAt(automation: Pick<Automation, "last_run">): string | null {
  return automation.last_run.kind === LAST_RUN_KIND.ran ? automation.last_run.at : null;
}

export function nextRunAt(automation: Pick<Automation, "next_run">): string | null {
  return automation.next_run.kind === NEXT_RUN_KIND.scheduled ? automation.next_run.at : null;
}

export function runningSince(automation: Pick<Automation, "activity">): string | null {
  return automation.activity.kind === ACTIVITY_KIND.idle ? null : automation.activity.since;
}

export function waitingOn(automation: Pick<Automation, "activity">): AutomationWaitingOn | null {
  return automation.activity.kind === ACTIVITY_KIND.waiting ? automation.activity.on : null;
}

export function descriptionText(description: AutomationDescription): string | null {
  return description.kind === DESCRIPTION_KIND.none ? null : description.text;
}

export function chosenModelId(model: AutomationModel): string | null {
  return model.kind === MODEL_KIND.chosen ? model.model_id : null;
}

export function lastResultText(automation: Pick<Automation, "last_result">): string | null {
  return automation.last_result.kind === LAST_RESULT_KIND.text ? automation.last_result.text : null;
}

export function manualRunAllowed(automation: Automation): boolean {
  return automation.kind === AUTOMATION_KIND.system ? automation.manual_run : true;
}
