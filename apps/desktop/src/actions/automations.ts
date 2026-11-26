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
import type { Automation } from "@/api/types";
import { listedTriggerSpec } from "@/domain/automation/triggerSchedule";
import { DESCRIPTION_KIND, AUTOMATION_KIND } from "@/domain/automation/automationKinds";
import type {
  CreateAutomationInput,
  SystemAutomationSetting,
  UpdateAutomationInput
} from "@arden-hq/protocol/automations";
import { getSessionPermission } from "@/api/permissions";
import { automationsRemote } from "@/stores/server-lists";
import { DEFAULT_APPROVAL_MODE, sessionApprovalMode } from "@arden-hq/protocol/permissions";
import { yoursChatId } from "@/domain/automation/automationFilters";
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

function duplicateAutomationPayload(
  source: Automation,
  approvalMode: CreateAutomationInput["approval_mode"]
): CreateAutomationInput {
  if (source.kind !== AUTOMATION_KIND.user) {
    throw new Error("A built-in Automation cannot be duplicated.");
  }
  const yoursChat = yoursChatId(source);
  return {
    chat:
      yoursChat === null
        ? { kind: AUTOMATION_CHAT_CHOICE_KIND.own }
        : { kind: AUTOMATION_CHAT_CHOICE_KIND.yours, session_id: yoursChat },
    name: `${source.name.trim() || UNTITLED_AUTOMATION_NAME} copy`,
    prompt: source.prompt,
    description:
      source.description.kind === DESCRIPTION_KIND.none
        ? { kind: DESCRIPTION_KIND.none }
        : { kind: DESCRIPTION_KIND.manual, text: source.description.text },
    model: source.model,
    history: source.history,
    triggers: source.triggers.map(listedTriggerSpec),
    enabled: true,
    approval_mode: approvalMode,
    cooldown: source.cooldown
  };
}

export async function duplicateAutomation(source: Automation): Promise<Automation> {
  const permission =
    source.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.own
      ? await getSessionPermission(source.chat.session_id)
      : undefined;
  const approvalMode =
    (permission === undefined ? null : sessionApprovalMode(permission)) ?? DEFAULT_APPROVAL_MODE;
  return createAutomation(duplicateAutomationPayload(source, approvalMode));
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
