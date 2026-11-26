import { isInternalAutomation } from "@/domain/automation/automationFilters";
import type { Automation } from "@arden-hq/protocol/automations";

export function groupAutomations(automations: Automation[]): {
  user: Automation[];
  system: Automation[];
} {
  const user: Automation[] = [];
  const system: Automation[] = [];
  for (const a of automations) (isInternalAutomation(a) ? system : user).push(a);
  return { user, system };
}
