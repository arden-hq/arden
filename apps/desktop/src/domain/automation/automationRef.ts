import type { Automation } from "@arden-hq/protocol/automations";

export function automationRefOf(
  automations: readonly Pick<Automation, "task_id" | "automation_ref">[] | null | undefined,
  taskId: string
): string | undefined {
  return automations?.find((automation) => automation.task_id === taskId)?.automation_ref;
}
