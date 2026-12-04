import type { JsonValue } from "@arden-hq/protocol";
import {
  APP_EVENT,
  AUTOMATION_EVENT_TYPE,
  DEFAULT_EVENT_LEAD_MINUTES,
  LEAD_EVENT,
  TRIGGER_STATE,
  TRIGGER_TYPE,
  decodeTimeTrigger,
  firstRunAt,
  type AutomationEventType,
  type AutomationTriggerSpec,
  type EventLead,
  type IntervalWindow,
  type RunOnlyIf,
  type ScheduleClock,
  type TimeTriggerSchedule
} from "@arden-hq/protocol/automations";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { isRecord, sameJson } from "@arden-hq/std/json";
import { formatDayClock } from "@arden-hq/std/time";
import { type CallArguments } from "@/domain/approval/approvalEdits";

export type AutomationCardRow = "name" | "prompt" | "reports" | "model" | "mode" | "when";

export const AUTOMATION_CARD_ROWS = {
  name: ["name"],
  when: ["triggers"],
  reports: ["chat", "chat_ref"],
  mode: ["approval_mode"],
  model: ["model"],
  prompt: ["prompt"]
} as const satisfies Record<AutomationCardRow, ReadonlyArray<string>>;

export const LEAD_CHOICES: ReadonlyArray<number> = [0, 15, 30, 60, 120];

export type Destination =
  | { readonly kind: "current" }
  | { readonly kind: "own" }
  | { readonly kind: "chat"; readonly ref: string };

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

const EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(AUTOMATION_EVENT_TYPE));

function isEventType(value: unknown): value is AutomationEventType {
  return typeof value === "string" && EVENT_TYPE_SET.has(value);
}

function nonEmptyText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function intervalWindow(start: string | undefined, end: string | undefined): IntervalWindow {
  if (start === undefined) {
    return end === undefined ? { kind: TRIGGER_STATE.all_day } : { kind: TRIGGER_STATE.until, end };
  }
  return end === undefined
    ? { kind: TRIGGER_STATE.from, start }
    : { kind: TRIGGER_STATE.between, start, end };
}

function parseToolTimeTrigger(
  raw: Readonly<Record<string, unknown>>
): AutomationTriggerSpec | undefined {
  const at = nonEmptyText(raw["at"]);
  const every = nonEmptyText(raw["every"]);
  const on = nonEmptyText(raw["on"]);
  const days = nonEmptyText(raw["days"]);
  const start = nonEmptyText(raw["start"]);
  const end = nonEmptyText(raw["end"]);
  if ((at === undefined) === (every === undefined)) return undefined;
  let schedule: TimeTriggerSchedule;
  if (at !== undefined) {
    if (start !== undefined || end !== undefined) return undefined;
    if (on !== undefined) {
      if (days !== undefined) return undefined;
      schedule = { kind: TRIGGER_STATE.once, at, on };
    } else if (days !== undefined) {
      schedule = { kind: TRIGGER_STATE.daily, at, days };
    } else {
      schedule = { kind: TRIGGER_STATE.next, at };
    }
  } else {
    if (on !== undefined || every === undefined) return undefined;
    schedule = {
      kind: TRIGGER_STATE.interval,
      every,
      days:
        days === undefined ? { kind: TRIGGER_STATE.every_day } : { kind: TRIGGER_STATE.days, days },
      window: intervalWindow(start, end)
    };
  }
  if (decodeTimeTrigger(schedule) === undefined) return undefined;
  return { type: TRIGGER_TYPE.time, schedule };
}

function parseToolEventTrigger(
  raw: Readonly<Record<string, unknown>>
): AutomationTriggerSpec | undefined {
  const eventType = raw["event_type"];
  if (!isEventType(eventType)) return undefined;
  const sentence = nonEmptyText(raw["run_only_if"]);
  const runOnlyIf: RunOnlyIf =
    sentence === undefined
      ? { kind: TRIGGER_STATE.any_event }
      : { kind: TRIGGER_STATE.sentence, sentence };
  const condition = { kind: TRIGGER_STATE.none } as const;
  if (eventType === LEAD_EVENT) {
    const minutes = nonNegativeInt(raw["lead_minutes"]);
    const lead: EventLead =
      minutes === undefined
        ? { kind: TRIGGER_STATE.default }
        : { kind: TRIGGER_STATE.minutes, minutes };
    return {
      type: TRIGGER_TYPE.event,
      event_type: eventType,
      lead,
      run_only_if: runOnlyIf,
      condition
    };
  }
  if (eventType === APP_EVENT) {
    const app = raw["mcp_event"];
    if (!isRecord(app)) return undefined;
    const server = nonEmptyText(app["server"]);
    const event = nonEmptyText(app["event"]);
    if (server === undefined || event === undefined) return undefined;
    const argsRaw = app["arguments"];
    const args = isRecord(argsRaw) ? (argsRaw as Readonly<Record<string, JsonValue>>) : {};
    return {
      type: TRIGGER_TYPE.event,
      event_type: eventType,
      mcp_event: { server, event, arguments: args },
      run_only_if: runOnlyIf,
      condition
    };
  }
  return {
    type: TRIGGER_TYPE.event,
    event_type: eventType,
    run_only_if: runOnlyIf,
    condition
  };
}

function parseToolTrigger(value: unknown): AutomationTriggerSpec | undefined {
  if (!isRecord(value)) return undefined;
  switch (value["type"]) {
    case TRIGGER_TYPE.time:
      return parseToolTimeTrigger(value);
    case TRIGGER_TYPE.event:
      return parseToolEventTrigger(value);
    case TRIGGER_TYPE.idle: {
      const minutes = positiveInt(value["idle_minutes"]);
      return minutes === undefined ? undefined : { type: TRIGGER_TYPE.idle, idle_minutes: minutes };
    }
    case TRIGGER_TYPE.count: {
      const everyN = positiveInt(value["every_n"]);
      return everyN === undefined ? undefined : { type: TRIGGER_TYPE.count, every_n: everyN };
    }
    default:
      return undefined;
  }
}

function toolTriggerFromSpec(trigger: AutomationTriggerSpec): JsonValue {
  switch (trigger.type) {
    case TRIGGER_TYPE.time: {
      const { schedule } = trigger;
      switch (schedule.kind) {
        case TRIGGER_STATE.next:
          return { type: TRIGGER_TYPE.time, at: schedule.at };
        case TRIGGER_STATE.once:
          return { type: TRIGGER_TYPE.time, at: schedule.at, on: schedule.on };
        case TRIGGER_STATE.daily:
          return { type: TRIGGER_TYPE.time, at: schedule.at, days: schedule.days };
        case TRIGGER_STATE.interval:
          return {
            type: TRIGGER_TYPE.time,
            every: schedule.every,
            ...(schedule.days.kind === TRIGGER_STATE.days ? { days: schedule.days.days } : {}),
            ...(schedule.window.kind === TRIGGER_STATE.from
              ? { start: schedule.window.start }
              : {}),
            ...(schedule.window.kind === TRIGGER_STATE.until ? { end: schedule.window.end } : {}),
            ...(schedule.window.kind === TRIGGER_STATE.between
              ? { start: schedule.window.start, end: schedule.window.end }
              : {})
          };
      }
    }
    case TRIGGER_TYPE.event: {
      const runOnlyIf =
        trigger.run_only_if.kind === TRIGGER_STATE.sentence
          ? { run_only_if: trigger.run_only_if.sentence }
          : {};
      if (trigger.event_type === LEAD_EVENT) {
        return {
          type: TRIGGER_TYPE.event,
          event_type: trigger.event_type,
          ...(trigger.lead.kind === TRIGGER_STATE.minutes
            ? { lead_minutes: trigger.lead.minutes }
            : {}),
          ...runOnlyIf
        };
      }
      if (trigger.event_type === APP_EVENT) {
        return {
          type: TRIGGER_TYPE.event,
          event_type: trigger.event_type,
          mcp_event: {
            server: trigger.mcp_event.server,
            event: trigger.mcp_event.event,
            arguments: trigger.mcp_event.arguments
          },
          ...runOnlyIf
        };
      }
      return {
        type: TRIGGER_TYPE.event,
        event_type: trigger.event_type,
        ...runOnlyIf
      };
    }
    case TRIGGER_TYPE.idle:
      return { type: TRIGGER_TYPE.idle, idle_minutes: trigger.idle_minutes };
    case TRIGGER_TYPE.count:
      return { type: TRIGGER_TYPE.count, every_n: trigger.every_n };
  }
}

export function cardTriggers(
  args: CallArguments
): ReadonlyArray<AutomationTriggerSpec> | undefined {
  const raw = args["triggers"];
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const parsed: AutomationTriggerSpec[] = [];
  for (const item of raw) {
    const spec = parseToolTrigger(item);
    if (spec === undefined) return undefined;
    parsed.push(spec);
  }
  return parsed;
}

export function withTriggers(
  args: CallArguments,
  triggers: ReadonlyArray<AutomationTriggerSpec>
): CallArguments {
  return { ...args, triggers: triggers.map(toolTriggerFromSpec) };
}

export function cardFirstRun(args: CallArguments, clock: ScheduleClock): number | undefined {
  const triggers = cardTriggers(args);
  return triggers === undefined ? undefined : firstRunAt(triggers, clock);
}

export function firstRunWords(at: number, now: number): string {
  return formatDayClock(at, now);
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
