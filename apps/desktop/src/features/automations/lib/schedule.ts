import { AUTOMATION_KIND, DESCRIPTION_KIND } from "@/domain/automation/automationKinds";
import { previewLine } from "@arden-hq/protocol/chat";
import type {
  AutomationChange,
  AutomationChatChoice,
  AutomationHistory,
  AutomationModel,
  CreateAutomationInput,
  UpdateAutomationInput
} from "@arden-hq/protocol/automations";
import type { ApprovalMode } from "@arden-hq/protocol/permissions";
import type { Automation } from "@/api/types";
import {
  DEFAULT_SCHEDULE,
  listedTriggerInput,
  listedTriggerSpec,
  scheduleFromTrigger,
  triggerFromSchedule,
  triggerSpecFromSchedule,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { chosenModelId, descriptionText } from "@/domain/automation/automationFacts";
import { cutText } from "@arden-hq/std/text";
import { AUTOMATION_CHAT_CHOICE_KIND, AUTOMATION_HISTORY } from "@/lib/protocolValues/automations";
import { UNTITLED_AUTOMATION_NAME } from "@/domain/automation/automationName";
import type { AutomationPreset } from "@/features/automations/lib/templates";

export interface FormState {
  name: string;
  description: string | null;
  prompt: string;
  schedule: Schedule;
  model: string | null;
  setup: AutomationSetup | null;
}

export interface AutomationSetup {
  chat: AutomationChatChoice;
  history: AutomationHistory;
}

export function followsChatModel(setup: AutomationSetup | null): boolean {
  return (
    setup?.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.yours &&
    setup.history === AUTOMATION_HISTORY.chat
  );
}

export function emptyForm(): FormState {
  return {
    name: "",
    description: null,
    prompt: "",
    schedule: { ...DEFAULT_SCHEDULE },
    model: null,
    setup: { chat: { kind: "own" }, history: "fresh" }
  };
}

function modelOf(id: string | null): AutomationModel {
  return id === null ? { kind: "inherited" } : { kind: "chosen", model_id: id };
}

export function formFromPreset(p: AutomationPreset): FormState {
  const f = emptyForm();
  f.name = p.name;
  f.description =
    p.description.kind === DESCRIPTION_KIND.manual ? p.description.text.trim() || null : null;
  f.prompt = p.prompt;
  f.setup = { chat: { kind: "own" }, history: p.history };
  const [trigger, ...otherTriggers] = p.triggers;
  if (trigger !== undefined) f.schedule = { ...scheduleFromTrigger(trigger), otherTriggers };
  return f;
}

export function formFromAutomation(a: Automation): FormState {
  const t = a.triggers[0];
  const f = emptyForm();
  f.name = a.name;
  f.description = descriptionText(a.description);
  f.prompt = a.prompt;
  f.model = chosenModelId(a.model);
  f.setup =
    a.kind === AUTOMATION_KIND.system
      ? null
      : {
          chat:
            a.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.own
              ? { kind: "own" }
              : { kind: "yours", session_id: a.chat.session_id },
          history: a.history
        };
  if (!t) return f;
  f.schedule = { ...scheduleFromTrigger(t), otherTriggers: a.triggers.slice(1) };
  return f;
}

export function automationName(name: string, prompt: string): string {
  const typed = name.trim();
  if (typed) return typed;
  const words = (previewLine(prompt) ?? "").split(" ").slice(0, 7).join(" ");
  if (!words) return UNTITLED_AUTOMATION_NAME;
  return cutText(words, 48);
}

export function buildPayload(f: FormState): UpdateAutomationInput {
  const changes: AutomationChange[] = [
    { kind: "name", name: automationName(f.name, f.prompt) },
    { kind: "prompt", prompt: f.prompt.trim() },
    { kind: "model", model: modelOf(f.model) },
    {
      kind: "triggers",
      triggers: [
        triggerFromSchedule(f.schedule),
        ...f.schedule.otherTriggers.map(listedTriggerInput)
      ]
    },
    ...(f.setup === null
      ? []
      : [
          { kind: "chat", chat: f.setup.chat } satisfies AutomationChange,
          { kind: "history", history: f.setup.history } satisfies AutomationChange
        ])
  ];
  return { changes };
}

export function buildCreatePayload(
  f: FormState,
  setup: AutomationSetup,
  approvalMode: ApprovalMode
): CreateAutomationInput {
  const description = f.description?.trim();
  return {
    chat: setup.chat,
    name: automationName(f.name, f.prompt),
    prompt: f.prompt.trim(),
    description: description ? { kind: "manual", text: description } : { kind: "none" },
    model: modelOf(f.model),
    history: setup.history,
    triggers: [
      triggerSpecFromSchedule(f.schedule),
      ...f.schedule.otherTriggers.map(listedTriggerSpec)
    ],
    enabled: true,
    approval_mode: approvalMode,
    cooldown: { kind: "none" }
  };
}
