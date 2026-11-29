import type {
  AutomationChange,
  AutomationChatChoice,
  AutomationHistory,
  AutomationModel,
  AutomationOldCondition,
  CreateAutomationInput,
  UpdateAutomationInput
} from "@arden-hq/protocol/automations";
import { previewLine } from "@arden-hq/protocol/chat";
import type { ApprovalMode } from "@arden-hq/protocol/permissions";
import { compactCount, quoted } from "@arden-hq/std/count";
import { cutText } from "@arden-hq/std/text";
import type { Automation } from "@/api/types";
import { chosenModelId, descriptionText } from "@/domain/automation/automationFacts";
import { isInternalAutomation } from "@/domain/automation/automationFilters";
import { UNTITLED_AUTOMATION_NAME } from "@/domain/automation/automationName";
import {
  DEFAULT_SCHEDULE,
  hasOldCondition,
  listedTriggerInput,
  listedTriggerSpec,
  scheduleFromTrigger,
  triggerFromSchedule,
  triggerHeadline,
  triggerSpecFromSchedule,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import type { AutomationPreset } from "@/features/automations/lib/templates";

export interface AutomationSetup {
  chat: AutomationChatChoice;
  history: AutomationHistory;
}

export interface FormState {
  name: string;
  description: string | null;
  prompt: string;
  schedule: Schedule;
  model: string | null;
  setup: AutomationSetup | null;
}

export function groupAutomations(automations: Automation[]): {
  user: Automation[];
  system: Automation[];
} {
  const user: Automation[] = [];
  const system: Automation[] = [];
  for (const a of automations) (isInternalAutomation(a) ? system : user).push(a);
  return { user, system };
}

export const followsChatModel = (setup: AutomationSetup | null): boolean =>
  setup?.chat.kind === "yours" && setup.history === "chat";

export const emptyForm = (): FormState => ({
  name: "",
  description: null,
  prompt: "",
  schedule: { ...DEFAULT_SCHEDULE },
  model: null,
  setup: { chat: { kind: "own" }, history: "fresh" }
});

const modelOf = (id: string | null): AutomationModel =>
  id === null ? { kind: "inherited" } : { kind: "chosen", model_id: id };

export function formFromPreset(p: AutomationPreset): FormState {
  const [trigger, ...otherTriggers] = p.triggers;
  return {
    ...emptyForm(),
    name: p.name,
    description: p.description.kind === "manual" ? p.description.text.trim() || null : null,
    prompt: p.prompt,
    setup: { chat: { kind: "own" }, history: p.history },
    schedule: trigger ? { ...scheduleFromTrigger(trigger), otherTriggers } : { ...DEFAULT_SCHEDULE }
  };
}

export function formFromAutomation(a: Automation): FormState {
  const [first, ...rest] = a.triggers;
  return {
    name: a.name,
    description: descriptionText(a.description),
    prompt: a.prompt,
    model: chosenModelId(a.model),
    setup:
      a.kind === "system"
        ? null
        : {
            chat:
              a.chat.kind === "own"
                ? { kind: "own" }
                : { kind: "yours", session_id: a.chat.session_id },
            history: a.history
          },
    schedule: first
      ? { ...scheduleFromTrigger(first), otherTriggers: rest }
      : { ...DEFAULT_SCHEDULE }
  };
}

export function automationName(name: string, prompt: string): string {
  const typed = name.trim();
  if (typed) return typed;
  const words = (previewLine(prompt) ?? "").split(" ").slice(0, 7).join(" ");
  return words ? cutText(words, 48) : UNTITLED_AUTOMATION_NAME;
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

export type RunSetupGroup = "when" | "where" | "how" | "limits";
export interface SummaryPart {
  readonly text: string;
  readonly set: boolean;
}
export interface RunSetupOpen {
  readonly group: RunSetupGroup | undefined;
  readonly trigger: number | undefined;
}
export const ALL_CLOSED: RunSetupOpen = { group: undefined, trigger: undefined };

export const toggleGroup = (state: RunSetupOpen, group: RunSetupGroup): RunSetupOpen =>
  state.group === group ? ALL_CLOSED : { group, trigger: group === "when" ? 0 : undefined };

export const toggleTrigger = (state: RunSetupOpen, index: number): RunSetupOpen => ({
  group: "when",
  trigger: state.trigger === index ? undefined : index
});

export function afterTriggerRemoved(
  state: RunSetupOpen,
  index: number,
  countAfter: number
): RunSetupOpen {
  if (state.trigger === undefined) return state;
  if (state.trigger > index) return { ...state, trigger: state.trigger - 1 };
  return state.trigger === index ? { ...state, trigger: Math.min(index, countAfter - 1) } : state;
}

export function triggerRowValue(row: Schedule, old: AutomationOldCondition | undefined): string {
  if (row.kind !== "event") return triggerHeadline(row);
  const sentence = row.runOnlyIf.trim();
  const parts = [
    ...(sentence ? [quoted(sentence)] : []),
    ...(hasOldCondition(row) && old !== undefined ? [old.words] : [])
  ];
  return parts.length === 0 ? triggerHeadline(row) : parts.join(" and ");
}

export function limitsSummary(limits: {
  background: number | null;
  pauseAt: number | null;
  cap: number | null;
}): SummaryPart[] {
  const own =
    limits.pauseAt !== null && (limits.background === null || limits.pauseAt < limits.background);
  const pause = own ? limits.pauseAt : limits.background;
  return [
    { text: pause === null ? "No plan stop" : `${pause}% of plan`, set: own },
    ...(limits.cap === null ? [] : [{ text: `${compactCount(limits.cap)} per run`, set: true }])
  ];
}
