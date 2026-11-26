import type { JsonValue } from "@arden-hq/protocol";
import {
  DEFAULT_EVENT_LEAD_MINUTES,
  firstRunAt,
  type AutomationTriggerSpec,
  type ScheduleClock
} from "@arden-hq/protocol/automations";
import {
  EDITABLE_KIND,
  type ApprovalPresentation,
  type ChatApprovalMode
} from "@arden-hq/protocol/chat";
import { type CallArguments } from "@/domain/approval/approvalEdits";
import { isRecord, sameJson } from "@arden-hq/std/json";
import { decodeJsonText } from "@/lib/data/jsonText";
import { formatDayClock } from "@arden-hq/std/time";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";
import { AUTOMATION_EVENT_TYPE, AUTOMATION_TRIGGER_TYPE } from "@/lib/protocolValues/automations";

const AUTOMATION_CARD_ROW = {
  name: "name",
  prompt: "prompt",
  reports: "reports",
  model: "model",
  mode: "mode",
  when: "when"
} as const;

export type AutomationCardRow = (typeof AUTOMATION_CARD_ROW)[keyof typeof AUTOMATION_CARD_ROW];

export const AUTOMATION_CARD_ROWS = {
  name: ["name"],
  when: ["triggers"],
  reports: ["chat", "chat_ref"],
  mode: ["approval_mode"],
  model: ["model"],
  prompt: ["prompt"]
} as const satisfies Record<AutomationCardRow, ReadonlyArray<string>>;

export const LEAD_CHOICES: ReadonlyArray<number> = [0, 15, 30, 60, 120];

export const DESTINATION_KIND = {
  chat: "chat",
  own: "own",
  current: "current"
} as const;

export type Destination =
  | { readonly kind: typeof DESTINATION_KIND.current }
  | { readonly kind: typeof DESTINATION_KIND.own }
  | { readonly kind: typeof DESTINATION_KIND.chat; readonly ref: string };

export interface AutomationApproval {
  readonly fields: ReadonlyArray<string>;
  readonly requested: CallArguments;
}

export function readAutomationApproval(
  toolName: string,
  presentation: ApprovalPresentation | undefined
): AutomationApproval | null {
  if (
    toolDisplay(toolName).card !== TOOL_DISPLAY_CARD.automation ||
    presentation === undefined ||
    presentation.editable.kind === EDITABLE_KIND.fixed
  )
    return null;
  return { fields: presentation.editable.fields, requested: presentation.editable.arguments };
}

export function destinationOf(args: CallArguments): Destination {
  const ref = args["chat_ref"];
  if (typeof ref === "string") return { kind: "chat", ref };
  return args["chat"] === DESTINATION_KIND.current ? { kind: "current" } : { kind: "own" };
}

export function withDestination(args: CallArguments, destination: Destination): CallArguments {
  const { chat: _chat, chat_ref: _ref, approval_mode: mode, ...rest } = args;
  switch (destination.kind) {
    case DESTINATION_KIND.current:
      return { ...rest, chat: "current" };
    case DESTINATION_KIND.own:
      return { ...rest, chat: "own", ...(mode === undefined ? {} : { approval_mode: mode }) };
    case DESTINATION_KIND.chat:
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
): ReadonlyArray<AutomationTriggerSpec> | undefined {
  const raw = args["triggers"];
  if (!Array.isArray(raw) || !raw.every(isTriggerSpecJson)) return undefined;
  return raw;
}

const TRIGGER_TYPES: ReadonlySet<string> = new Set(Object.values(AUTOMATION_TRIGGER_TYPE));

function isTriggerSpecJson(value: unknown): value is AutomationTriggerSpec {
  return isRecord(value) && typeof value["type"] === "string" && TRIGGER_TYPES.has(value["type"]);
}

export function withTriggers(
  args: CallArguments,
  triggers: ReadonlyArray<AutomationTriggerSpec>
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

function triggersJson(triggers: ReadonlyArray<AutomationTriggerSpec>): JsonValue {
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
    row === AUTOMATION_CARD_ROW.reports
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
  return trigger["type"] === AUTOMATION_TRIGGER_TYPE.event &&
    trigger["event_type"] === AUTOMATION_EVENT_TYPE.eventApproaching
    ? trigger
    : undefined;
}
