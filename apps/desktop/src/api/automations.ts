import {
  automationDecoders,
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
import { announcePermissionsChanged } from "@/api/permissions";
import { apiDecoded } from "@/api/core";
import type { Automation, AutomationRun } from "@/api/types";

export async function listAutomationsApi(): Promise<Automation[]> {
  const r = await apiDecoded(automationRoutes.collection, automationDecoders.list);
  return [...r.automations];
}

export async function listAutomationRunsApi(taskId: string, limit = 30): Promise<AutomationRun[]> {
  const r = await apiDecoded(automationRoutes.runs(taskId, { limit }), automationDecoders.runs);
  return [...r.runs];
}

export async function fetchEventCatalogApi(): Promise<AutomationEventCatalogEntry[]> {
  const response = await apiDecoded(automationRoutes.eventCatalog, automationDecoders.eventCatalog);
  return [...response.events];
}

export async function createAutomationApi(payload: CreateAutomationInput): Promise<Automation> {
  return apiDecoded(automationRoutes.collection, automationDecoders.automation, {
    method: "POST",
    body: automationRequests.create(payload)
  });
}

export async function updateAutomationApi(
  taskId: string,
  patch: UpdateAutomationInput
): Promise<Automation> {
  const updated = await apiDecoded(automationRoutes.item(taskId), automationDecoders.automation, {
    method: "PATCH",
    body: automationRequests.update(patch)
  });
  announcePermissionsChanged();
  return updated;
}

export async function resetAutomationSettingApi(
  taskId: string,
  setting: SystemAutomationSetting
): Promise<Automation> {
  return apiDecoded(automationRoutes.reset(taskId), automationDecoders.automation, {
    method: "POST",
    body: automationRequests.reset({ setting })
  });
}

export async function generateAutomationDescriptionApi(taskId: string): Promise<Automation> {
  return apiDecoded(automationRoutes.description(taskId), automationDecoders.automation, {
    method: "POST"
  });
}

export async function toggleAutomationApi(taskId: string): Promise<ToggleAutomationResponse> {
  return apiDecoded(automationRoutes.toggle(taskId), automationDecoders.toggled, {
    method: "POST"
  });
}

export async function runAutomationApi(taskId: string): Promise<RunAutomationResponse> {
  return apiDecoded(automationRoutes.run(taskId), automationDecoders.started, {
    method: "POST"
  });
}

export async function runAutomationWithEventApi(
  taskId: string,
  runId: number
): Promise<RunAutomationResponse> {
  return apiDecoded(automationRoutes.runWithEvent(taskId, runId), automationDecoders.started, {
    method: "POST"
  });
}

export async function deleteAutomationApi(taskId: string): Promise<DeleteAutomationResponse> {
  return apiDecoded(automationRoutes.item(taskId), automationDecoders.deleted, {
    method: "DELETE"
  });
}
