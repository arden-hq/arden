import { previewLine } from "@arden-hq/protocol/chat";
import type {
  AutomationChatChoice,
  AutomationHistory,
  CreateAutomationInput,
  UpdateAutomationInput
} from "@arden-hq/protocol/automations";
import type { Automation, AutomationTrigger, AutomationTriggerInput } from "@/api/types";
import {
  DEFAULT_SCHEDULE,
  scheduleFromTrigger,
  triggerFromSchedule,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { cutText } from "@arden-hq/std/text";
import { AUTOMATION_CHAT_CHOICE_KIND, AUTOMATION_HISTORY } from "@/lib/protocolValues/automations";
import { UNTITLED_AUTOMATION_NAME } from "@/domain/automation/automationName";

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

export function formFromPreset(p: CreateAutomationInput): FormState {
  const f = emptyForm();
  f.name = p.name ?? "";
  f.description = p.description?.trim() || null;
  f.prompt = p.prompt ?? "";
  f.model = p.model ?? null;
  f.setup = { chat: p.chat ?? { kind: "own" }, history: p.history };
  const [trigger, ...otherTriggers] = p.triggers;
  if (trigger !== undefined) f.schedule = { ...scheduleFromTrigger(trigger), otherTriggers };
  return f;
}

export function formFromAutomation(a: Automation): FormState {
  const t = a.triggers[0];
  const f = emptyForm();
  f.name = a.name;
  f.description = a.description;
  f.prompt = a.prompt;
  f.model = a.model;
  f.setup =
    a.chat === null || a.history === null
      ? null
      : {
          chat:
            a.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.own
              ? { kind: "own" }
              : { kind: "yours", session_id: a.chat.session_id },
          history: a.history
        };
  if (!t) return f;
  f.schedule = {
    ...scheduleFromTrigger(t),
    otherTriggers: a.triggers.slice(1).map(triggerToInput)
  };
  return f;
}

function triggerToInput(trigger: AutomationTrigger): AutomationTriggerInput {
  return { ...trigger };
}

export function automationName(name: string, prompt: string): string {
  const typed = name.trim();
  if (typed) return typed;
  const words = (previewLine(prompt) ?? "").split(" ").slice(0, 7).join(" ");
  if (!words) return UNTITLED_AUTOMATION_NAME;
  return cutText(words, 48);
}

function payloadFields(f: FormState) {
  return {
    name: automationName(f.name, f.prompt),
    prompt: f.prompt.trim(),
    model: f.model,
    triggers: [triggerFromSchedule(f.schedule), ...f.schedule.otherTriggers]
  };
}

export function buildPayload(f: FormState): UpdateAutomationInput {
  return {
    ...payloadFields(f),
    ...(f.setup === null ? {} : { chat: f.setup.chat, history: f.setup.history })
  };
}

export function buildCreatePayload(f: FormState, setup: AutomationSetup): CreateAutomationInput {
  const description = f.description?.trim();
  return {
    ...payloadFields(f),
    ...(description ? { description } : {}),
    ...(setup.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.own ? {} : { chat: setup.chat }),
    history: setup.history
  };
}
