import {
  automationRequests,
  automationRoutes,
  type AutomationEventCatalogEntry,
  type CreateAutomationInput,
  type DeleteAutomationResponse,
  type RunAutomationResponse,
  type SystemAutomationSetting,
  type ToggleAutomationResponse,
  type UpdateAutomationInput
} from "@arden-hq/protocol/automations";
import { apiJson } from "@/api/core";
import type { Automation, AutomationRun } from "@/api/types";

export async function listAutomationsApi(): Promise<Automation[]> {
  const r = await apiJson<{ readonly automations: ReadonlyArray<Automation> }>(
    automationRoutes.collection
  );
  return [...r.automations];
}

export async function listAutomationRunsApi(taskId: string, limit = 30): Promise<AutomationRun[]> {
  const r = await apiJson<{ readonly runs: ReadonlyArray<AutomationRun> }>(
    automationRoutes.runs(taskId, { limit })
  );
  return [...r.runs];
}

export async function fetchEventCatalogApi(): Promise<AutomationEventCatalogEntry[]> {
  const response = await apiJson<{ readonly events: ReadonlyArray<AutomationEventCatalogEntry> }>(
    automationRoutes.eventCatalog
  );
  return [...response.events];
}

export async function createAutomationApi(payload: CreateAutomationInput): Promise<Automation> {
  return apiJson<Automation>(automationRoutes.collection, {
    method: "POST",
    body: automationRequests.create(payload)
  });
}

export async function updateAutomationApi(
  taskId: string,
  patch: UpdateAutomationInput
): Promise<Automation> {
  return apiJson<Automation>(automationRoutes.item(taskId), {
    method: "PATCH",
    body: automationRequests.update(patch)
  });
}

export async function resetAutomationSettingApi(
  taskId: string,
  setting: SystemAutomationSetting
): Promise<Automation> {
  return apiJson<Automation>(automationRoutes.reset(taskId), {
    method: "POST",
    body: automationRequests.reset({ setting })
  });
}

export async function generateAutomationDescriptionApi(taskId: string): Promise<Automation> {
  return apiJson<Automation>(automationRoutes.description(taskId), {
    method: "POST"
  });
}

export async function toggleAutomationApi(taskId: string): Promise<ToggleAutomationResponse> {
  return apiJson<ToggleAutomationResponse>(automationRoutes.toggle(taskId), {
    method: "POST"
  });
}

export async function runAutomationApi(taskId: string): Promise<RunAutomationResponse> {
  return apiJson<RunAutomationResponse>(automationRoutes.run(taskId), {
    method: "POST"
  });
}

export async function runAutomationWithEventApi(
  taskId: string,
  runId: number
): Promise<RunAutomationResponse> {
  return apiJson<RunAutomationResponse>(automationRoutes.runWithEvent(taskId, runId), {
    method: "POST"
  });
}

export async function deleteAutomationApi(taskId: string): Promise<DeleteAutomationResponse> {
  return apiJson<DeleteAutomationResponse>(automationRoutes.item(taskId), {
    method: "DELETE"
  });
}
