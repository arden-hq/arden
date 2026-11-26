import type { JsonValue } from "@arden-hq/protocol";
import {
  DEFAULT_EVENT_LEAD_MINUTES,
  automationTriggerInputs,
  firstRunAt,
  type AutomationTriggerInput,
  type ScheduleClock
} from "@arden-hq/protocol/automations";
import type { ApprovalPresentation, ChatApprovalMode } from "@arden-hq/protocol/chat";
import { type CallArguments } from "@/domain/approval/approvalEdits";
import { sameJson } from "@arden-hq/std/json";
import { decodeJsonText } from "@/lib/data/jsonText";
import { formatDayClock } from "@arden-hq/std/time";
import { toolDisplay } from "@/domain/tool-display";

export const AUTOMATION_CARD_ROWS = {
  name: ["name"],
  when: ["triggers"],
  reports: ["chat", "chat_ref"],
  mode: ["approval_mode"],
  model: ["model"],
  prompt: ["prompt"]
} as const satisfies Record<string, ReadonlyArray<string>>;

export type AutomationCardRow = keyof typeof AUTOMATION_CARD_ROWS;

export const LEAD_CHOICES: ReadonlyArray<number> = [0, 15, 30, 60, 120];

export type Destination =
  | { readonly kind: "current" }
  | { readonly kind: "own" }
  | { readonly kind: "chat"; readonly ref: string };

export interface AutomationApproval {
  readonly fields: ReadonlyArray<string>;
  readonly requested: CallArguments;
}

export function readAutomationApproval(
  toolName: string,
  presentation: ApprovalPresentation | undefined
): AutomationApproval | null {
  if (toolDisplay(toolName).card !== "automation" || presentation?.editable === undefined)
    return null;
  return { fields: presentation.editable.fields, requested: presentation.editable.arguments };
}

export function destinationOf(args: CallArguments): Destination {
  const ref = args["chat_ref"];
  if (typeof ref === "string") return { kind: "chat", ref };
  return args["chat"] === "current" ? { kind: "current" } : { kind: "own" };
}

export function withDestination(args: CallArguments, destination: Destination): CallArguments {
  const { chat: _chat, chat_ref: _ref, approval_mode: mode, ...rest } = args;
  switch (destination.kind) {
    case "current":
      return { ...rest, chat: "current" };
    case "own":
      return { ...rest, chat: "own", ...(mode === undefined ? {} : { approval_mode: mode }) };
    case "chat":
      return { ...rest, chat_ref: destination.ref };
  }
}

export function eventLead(args: CallArguments): number | undefined {
  const trigger = loneEventTrigger(args);
  if (trigger === undefined) return undefined;
  const lead = trigger["lead_minutes"];
  return typeof lead === "number" ? lead : DEFAULT_EVENT_LEAD_MINUTES;
}

export function withLead(args: CallArguments, minutes: number): CallArguments {
  const trigger = loneEventTrigger(args);
  if (trigger === undefined) return args;
  return { ...args, triggers: [{ ...trigger, lead_minutes: minutes }] };
}

export function cardTriggers(
  args: CallArguments
): ReadonlyArray<AutomationTriggerInput> | undefined {
  return automationTriggerInputs(args["triggers"]);
}

export function withTriggers(
  args: CallArguments,
  triggers: ReadonlyArray<AutomationTriggerInput>
): CallArguments {
  return { ...args, triggers: triggersJson(triggers) };
}

export function cardFirstRun(args: CallArguments, clock: ScheduleClock): number | undefined {
  const triggers = cardTriggers(args);
  return triggers === undefined ? undefined : firstRunAt(triggers, clock);
}

export function firstRunWords(at: number, now: number): string {
  return formatDayClock(at, now);
}

function triggersJson(triggers: ReadonlyArray<AutomationTriggerInput>): JsonValue {
  const json = decodeJsonText(JSON.stringify(triggers));
  return json as JsonValue;
}

export function withMode(args: CallArguments, mode: ChatApprovalMode): CallArguments {
  return { ...args, approval_mode: mode };
}

export function withModel(args: CallArguments, model: string | null): CallArguments {
  const { model: _model, ...rest } = args;
  return model === null ? rest : { ...rest, model };
}

export function rowEdited(
  row: AutomationCardRow,
  requested: CallArguments,
  current: CallArguments
): boolean {
  return AUTOMATION_CARD_ROWS[row].some((field) => !sameJson(requested[field], current[field]));
}

export function resetRow(
  row: AutomationCardRow,
  requested: CallArguments,
  current: CallArguments
): CallArguments {
  const fields: ReadonlyArray<string> =
    row === "reports"
      ? [...AUTOMATION_CARD_ROWS.reports, "approval_mode"]
      : AUTOMATION_CARD_ROWS[row];
  const next: Record<string, JsonValue> = { ...current };
  for (const field of fields) {
    const value = requested[field];
    if (value === undefined) delete next[field];
    else next[field] = value;
  }
  return next;
}

export function editablePatch(
  fields: ReadonlyArray<string>,
  current: CallArguments
): CallArguments {
  return Object.fromEntries(
    fields.flatMap((field) => {
      const value = current[field];
      return value === undefined ? [] : [[field, value] as const];
    })
  );
}

function loneEventTrigger(args: CallArguments): Readonly<Record<string, JsonValue>> | undefined {
  const triggers = args["triggers"];
  if (!Array.isArray(triggers) || triggers.length !== 1) return undefined;
  const [trigger] = triggers;
  if (typeof trigger !== "object" || trigger === null || Array.isArray(trigger)) return undefined;
  return trigger["type"] === "event" && trigger["event_type"] === "event_approaching"
    ? trigger
    : undefined;
}
