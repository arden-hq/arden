import type {
  Automation,
  AutomationDescription,
  AutomationModel,
  AutomationWaitingOn
} from "@arden-hq/protocol/automations";

export function lastRunAt(automation: Pick<Automation, "last_run">): string | null {
  return automation.last_run.kind === "ran" ? automation.last_run.at : null;
}

export function nextRunAt(automation: Pick<Automation, "next_run">): string | null {
  return automation.next_run.kind === "scheduled" ? automation.next_run.at : null;
}

export function runningSince(automation: Pick<Automation, "activity">): string | null {
  return automation.activity.kind === "idle" ? null : automation.activity.since;
}

export function waitingOn(automation: Pick<Automation, "activity">): AutomationWaitingOn | null {
  return automation.activity.kind === "waiting" ? automation.activity.on : null;
}

export function descriptionText(description: AutomationDescription): string | null {
  return description.kind === "none" ? null : description.text;
}

export function chosenModelId(model: AutomationModel): string | null {
  return model.kind === "chosen" ? model.model_id : null;
}

export function lastResultText(automation: Pick<Automation, "last_result">): string | null {
  return automation.last_result.kind === "text" ? automation.last_result.text : null;
}

export function manualRunAllowed(automation: Automation): boolean {
  return automation.kind === "system" ? automation.manual_run : true;
}
