import {
  createAutomationApi,
  deleteAutomationApi,
  generateAutomationDescriptionApi,
  resetAutomationSettingApi,
  runAutomationApi,
  runAutomationWithEventApi,
  toggleAutomationApi,
  updateAutomationApi
} from "@/api/automations";
import type { Automation, AutomationTrigger, AutomationTriggerInput } from "@/api/types";
import type {
  CreateAutomationInput,
  SystemAutomationSetting,
  UpdateAutomationInput
} from "@arden-hq/protocol/automations";
import { getSessionPermission } from "@/api/permissions";
import { automationsRemote } from "@/stores/server-lists";
import { DEFAULT_APPROVAL_MODE } from "@arden-hq/protocol/permissions";
import { yoursChatId } from "@/domain/automation/automationFilters";
import { SESSION_PERMISSION_KIND } from "@/lib/protocolValues/permissions";
import { UNTITLED_AUTOMATION_NAME } from "@/domain/automation/automationName";
import { AUTOMATION_CHAT_CHOICE_KIND } from "@/lib/protocolValues/automations";

export function fetchAutomations(): Promise<void> {
  return automationsRemote.refresh();
}

export async function createAutomation(payload: CreateAutomationInput): Promise<Automation> {
  const automation = await createAutomationApi(payload);
  await fetchAutomations();
  return automation;
}

function duplicateTrigger(trigger: AutomationTrigger): AutomationTriggerInput {
  return { ...trigger };
}

function duplicateAutomationPayload(source: Automation): CreateAutomationInput {
  if (source.system !== null || source.chat === null || source.history === null) {
    throw new Error("A built-in Automation cannot be duplicated.");
  }
  const yoursChat = yoursChatId(source);
  return {
    ...(yoursChat === null ? {} : { chat: { kind: "yours", session_id: yoursChat } }),
    name: `${source.name.trim() || UNTITLED_AUTOMATION_NAME} copy`,
    prompt: source.prompt,
    ...(source.description ? { description: source.description } : {}),
    model: source.model,
    history: source.history,
    triggers: source.triggers.map(duplicateTrigger),
    cooldown_minutes: source.cooldown_minutes
  };
}

export async function duplicateAutomation(source: Automation): Promise<Automation> {
  const payload = duplicateAutomationPayload(source);
  if (source.chat?.kind !== AUTOMATION_CHAT_CHOICE_KIND.own) return createAutomation(payload);
  const permission = await getSessionPermission(source.chat.session_id);
  const approvalMode =
    permission.kind === SESSION_PERMISSION_KIND.chat ||
    permission.kind === SESSION_PERMISSION_KIND.inherited
      ? (permission.approval_mode ?? DEFAULT_APPROVAL_MODE)
      : DEFAULT_APPROVAL_MODE;
  return createAutomation({ ...payload, approval_mode: approvalMode });
}

export async function updateAutomation(
  taskId: string,
  patch: UpdateAutomationInput
): Promise<Automation> {
  const automation = await updateAutomationApi(taskId, patch);
  await fetchAutomations();
  return automation;
}

export async function resetAutomationSetting(
  taskId: string,
  setting: SystemAutomationSetting
): Promise<Automation> {
  const automation = await resetAutomationSettingApi(taskId, setting);
  await fetchAutomations();
  return automation;
}

export async function generateAutomationDescription(taskId: string): Promise<Automation> {
  const automation = await generateAutomationDescriptionApi(taskId);
  await fetchAutomations();
  return automation;
}

export async function toggleAutomation(taskId: string): Promise<void> {
  try {
    const saved = await toggleAutomationApi(taskId);
    const held = automationsRemote.get();
    if (held) {
      automationsRemote.set(
        held.map((automation) =>
          automation.task_id === taskId ? { ...automation, enabled: saved.enabled } : automation
        )
      );
    }
  } catch (error) {
    void fetchAutomations();
    throw error;
  }
  await fetchAutomations();
}

export async function runAutomation(taskId: string): Promise<void> {
  await runAutomationApi(taskId);
  await fetchAutomations();
}

export async function runAutomationWithEvent(taskId: string, runId: number): Promise<void> {
  await runAutomationWithEventApi(taskId, runId);
  await fetchAutomations();
}

export async function deleteAutomation(taskId: string): Promise<void> {
  await deleteAutomationApi(taskId);
  await fetchAutomations();
}
