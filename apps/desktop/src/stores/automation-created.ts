import { isRecord } from "@arden-hq/std/json";

export interface AutomationCreated {
  readonly automationRef: string;
  readonly name: string;
  readonly nextRunAt: string | null;
}

export function automationCreatedFromToolResultData(data: unknown): AutomationCreated | undefined {
  if (!isRecord(data)) return undefined;
  const { automation_ref: automationRef, name, next_run_at: nextRunAt } = data;
  if (typeof automationRef !== "string" || typeof name !== "string") return undefined;
  return {
    automationRef,
    name,
    nextRunAt: typeof nextRunAt === "string" ? nextRunAt : null
  };
}
