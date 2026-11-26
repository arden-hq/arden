import { formatDayWord, parseCalendarDay, wallClockWords } from "@arden-hq/std/time";
import { countOf } from "@arden-hq/std/count";
import { appEventLabel } from "@/domain/automation/appEvents";
import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  parseIntervalMinutes,
  type AutomationEventType,
  type AutomationCondition,
  type AutomationOldCondition,
  type McpEventSelector
} from "@arden-hq/protocol/automations";
import type { JsonValue } from "@arden-hq/protocol";
import type {
  AutomationConditionInput,
  AutomationTrigger,
  AutomationTriggerInput
} from "@/api/types";
import { daysPhrase, everyPhrase, intervalOf, INTERVAL_UNIT } from "@/domain/automation/cadence";
import {
  AUTOMATION_CONDITION_KIND,
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_TRIGGER_TYPE
} from "@/lib/protocolValues/automations";

type ComparisonInput = Extract<AutomationConditionInput, { kind: "compare" }>;
export type ConditionOperand =
  | { readonly given: false }
  | { readonly given: true; readonly value: JsonValue };

export type ConditionRow = Omit<ComparisonInput, "value"> & {
  readonly operand: ConditionOperand;
};

const NO_OPERAND: ConditionOperand = { given: false };

export const givenOperand = (value: JsonValue): ConditionOperand => ({ given: true, value });

export const shownOperand = (operand: ConditionOperand): JsonValue =>
  operand.given ? operand.value : null;

const operandOf = (value: JsonValue | undefined): ConditionOperand =>
  value === undefined ? NO_OPERAND : givenOperand(value);

export const SCHEDULE_KIND = {
  at: "at",
  every: "every",
  event: "event",
  idle: "idle",
  count: "count"
} as const;
type ScheduleKind = (typeof SCHEDULE_KIND)[keyof typeof SCHEDULE_KIND];
const DEFAULT_EVENT_TYPE: AutomationEventType = "wiki.changed";

export interface Schedule {
  id: string | null;
  kind: ScheduleKind;
  at: string;
  on: string;
  every: string;
  days: string;
  start: string;
  end: string;
  event: AutomationEventType;
  lead: string;
  mcpEvent: McpEventSelector | null;
  conditions: ConditionRow[];
  nestedCondition: AutomationCondition | null;
  runOnlyIf: string;
  idleMinutes: string;
  everyN: string;
  otherTriggers: AutomationTriggerInput[];
}

export const DEFAULT_SCHEDULE: Schedule = {
  id: null,
  kind: "at",
  at: "09:00",
  on: "",
  every: "30m",
  days: "daily",
  start: "",
  end: "",
  event: DEFAULT_EVENT_TYPE,
  lead: "",
  mcpEvent: null,
  conditions: [],
  nestedCondition: null,
  runOnlyIf: "",
  idleMinutes: "10",
  everyN: "10",
  otherTriggers: []
};

function conditionToForm(
  input: AutomationCondition | AutomationConditionInput | null | undefined
): Pick<Schedule, "conditions" | "nestedCondition"> {
  if (input === null || input === undefined) {
    return { conditions: [], nestedCondition: null };
  }
  const condition = normalizeCondition(input);
  if (condition.kind === AUTOMATION_CONDITION_KIND.compare) {
    return { conditions: [conditionRow(condition)], nestedCondition: null };
  }
  if (
    condition.kind === AUTOMATION_CONDITION_KIND.and &&
    condition.conditions.every(isComparison)
  ) {
    return {
      conditions: condition.conditions.map(conditionRow),
      nestedCondition: null
    };
  }
  return { conditions: [], nestedCondition: condition };
}

function conditionRow(entry: ComparisonInput): ConditionRow {
  const { value, ...rest } = entry;
  return { ...rest, operand: operandOf(value) };
}

function conditionFromForm(schedule: Schedule): AutomationConditionInput | undefined {
  if (schedule.nestedCondition !== null) return normalizeCondition(schedule.nestedCondition);
  const conditions = schedule.conditions.filter((row) => row.field.trim() && row.op);
  if (conditions.length === 0) return undefined;
  const normalized = conditions.map((row): ComparisonInput => ({
    kind: "compare",
    field: row.field,
    op: row.op,
    ...(row.operand.given ? { value: row.operand.value } : {})
  }));
  return normalized.length === 1 ? normalized[0] : { kind: "and", conditions: normalized };
}

function normalizeCondition(
  input: AutomationCondition | AutomationConditionInput
): AutomationCondition {
  switch (input.kind) {
    case AUTOMATION_CONDITION_KIND.compare:
      return {
        kind: input.kind,
        field: input.field,
        op: input.op,
        ...(input.value === undefined ? {} : { value: input.value })
      };
    case AUTOMATION_CONDITION_KIND.not:
      return { kind: input.kind, condition: normalizeCondition(input.condition) };
    case AUTOMATION_CONDITION_KIND.and:
    case AUTOMATION_CONDITION_KIND.or:
      return {
        kind: input.kind,
        conditions: input.conditions.map(normalizeCondition)
      };
  }
}

function isComparison(
  condition: AutomationCondition
): condition is Extract<AutomationCondition, { kind: "compare" }> {
  return condition.kind === AUTOMATION_CONDITION_KIND.compare;
}

export function scheduleFromTrigger(t: AutomationTrigger | AutomationTriggerInput): Schedule {
  const base = { ...DEFAULT_SCHEDULE, id: t.id ?? null };
  if (t.type === AUTOMATION_TRIGGER_TYPE.time && t.every) {
    return {
      ...base,
      kind: "every",
      every: t.every,
      days: t.days ?? "",
      start: t.start ?? "",
      end: t.end ?? ""
    };
  }
  if (t.type === AUTOMATION_TRIGGER_TYPE.time && t.at) {
    return { ...base, kind: "at", at: t.at, on: t.on ?? "", days: t.days ?? "" };
  }
  if (t.type === AUTOMATION_TRIGGER_TYPE.event) {
    return {
      ...base,
      kind: "event",
      event: t.event_type,
      lead: t.lead_minutes === undefined ? "" : String(t.lead_minutes),
      mcpEvent:
        t.mcp_event === undefined || t.mcp_event === null
          ? null
          : {
              server: t.mcp_event.server,
              event: t.mcp_event.event,
              arguments: t.mcp_event.arguments ?? {}
            },
      ...conditionToForm(t.condition),
      runOnlyIf: t.run_only_if ?? ""
    };
  }
  if (t.type === AUTOMATION_TRIGGER_TYPE.idle) {
    return {
      ...base,
      kind: "idle",
      idleMinutes: t.idle_minutes != null ? String(t.idle_minutes) : base.idleMinutes
    };
  }
  if (t.type === AUTOMATION_TRIGGER_TYPE.count) {
    return { ...base, kind: "count", everyN: t.every_n != null ? String(t.every_n) : base.everyN };
  }
  return base;
}

export function triggerFromSchedule(s: Schedule): AutomationTriggerInput {
  return s.id === null ? triggerInput(s) : { ...triggerInput(s), id: s.id };
}

function triggerInput(s: Schedule): AutomationTriggerInput {
  if (s.kind === SCHEDULE_KIND.idle) return { type: "idle", idle_minutes: Number(s.idleMinutes) };
  if (s.kind === SCHEDULE_KIND.count) return { type: "count", every_n: Number(s.everyN) };
  if (s.kind === SCHEDULE_KIND.event) {
    const lead = s.lead.trim();
    const condition = conditionFromForm(s);
    const runOnlyIf = s.runOnlyIf.trim();
    const absent = s.id === undefined ? undefined : null;
    const leadMinutes = lead ? Number(lead) : absent;
    const kept = condition ?? absent;
    const sentence = runOnlyIf || absent;
    return {
      type: "event",
      event_type: s.event,
      ...(s.event === AUTOMATION_EVENT_TYPE.eventApproaching && leadMinutes !== undefined
        ? { lead_minutes: leadMinutes }
        : {}),
      ...(s.event === AUTOMATION_EVENT_TYPE.mcpEvent && s.mcpEvent !== null
        ? { mcp_event: s.mcpEvent }
        : {}),
      ...(kept === undefined ? {} : { condition: kept }),
      ...(sentence === undefined ? {} : { run_only_if: sentence })
    };
  }
  const days = s.days.trim();
  if (s.kind === SCHEDULE_KIND.every) {
    return {
      type: "time",
      every: s.every.trim(),
      ...(days ? { days } : {}),
      ...(s.start ? { start: s.start } : {}),
      ...(s.end ? { end: s.end } : {})
    };
  }
  if (s.on) return { type: "time", at: s.at, on: s.on };
  return { type: "time", at: s.at, ...(days ? { days } : {}) };
}

function relativeDay(iso: string, now: Date): string | null {
  const then = new Date(iso);
  return Number.isNaN(then.getTime()) ? null : formatDayWord(then, now);
}

export function scheduleLabel(s: Schedule, nextRunAt?: string | null): string {
  if (s.kind !== SCHEDULE_KIND.event) return triggerHeadline(s, nextRunAt);
  const conditionCount =
    s.nestedCondition === undefined
      ? s.conditions.filter((row) => row.field.trim() && row.op).length
      : 1;
  const conditions = conditionCount === 0 ? "" : `, ${countOf(conditionCount, "condition")}`;
  return `${eventPhrase(s)}${conditions}`;
}

export function triggerHeadline(s: Schedule, nextRunAt?: string | null): string {
  if (s.kind === SCHEDULE_KIND.idle)
    return AUTOMATION_ACTIVITY_TRIGGERS.idle.summary(Number(s.idleMinutes));
  if (s.kind === SCHEDULE_KIND.count)
    return AUTOMATION_ACTIVITY_TRIGGERS.count.summary(Number(s.everyN));
  if (s.kind === SCHEDULE_KIND.at) {
    if (s.on) return `${s.on} at ${wallClockWords(s.at)}`;
    if (!s.days.trim()) {
      const day = nextRunAt ? relativeDay(nextRunAt, new Date()) : null;
      return day ? `${day} at ${wallClockWords(s.at)}` : `Once at ${wallClockWords(s.at)}`;
    }
    const days = daysPhrase(s.days);
    return `${days ? `${days.charAt(0).toUpperCase()}${days.slice(1)}` : "Every day"} at ${wallClockWords(s.at)}`;
  }
  if (s.kind === SCHEDULE_KIND.every) {
    const interval = intervalOf(s.every);
    const base = interval ? everyPhrase(interval) : `Every ${s.every}`;
    const windowed = (s.start || s.end) && interval?.unit !== INTERVAL_UNIT.days;
    const win = windowed
      ? `, ${wallClockWords(s.start || "00:00")}–${wallClockWords(s.end || "24:00")}`
      : "";
    const days = daysPhrase(s.days);
    return `${base}${win}${days ? `, ${days}` : ""}`;
  }
  return eventPhrase(s);
}

function eventPhrase(s: Schedule): string {
  if (s.event === AUTOMATION_EVENT_TYPE.eventApproaching) {
    const lead = s.lead.trim();
    return lead ? `${lead} minutes before a calendar event` : "Before a calendar event";
  }
  if (s.event === AUTOMATION_EVENT_TYPE.mcpEvent && s.mcpEvent !== null) {
    return `${s.mcpEvent.server}: ${appEventLabel(s.mcpEvent.event)}`;
  }
  return AUTOMATION_EVENTS[s.event].label;
}

export function isRuntimeTriggerType(type: AutomationTriggerInput["type"]): boolean {
  return (
    type === AUTOMATION_TRIGGER_TYPE.time ||
    type === AUTOMATION_TRIGGER_TYPE.event ||
    type === AUTOMATION_TRIGGER_TYPE.idle ||
    type === AUTOMATION_TRIGGER_TYPE.count
  );
}

export function triggerKind(s: Schedule): AutomationTriggerInput["type"] {
  return s.kind === SCHEDULE_KIND.at || s.kind === SCHEDULE_KIND.every ? "time" : s.kind;
}

export function runtimeTriggersOnly(s: Schedule): boolean {
  return (
    isRuntimeTriggerType(triggerKind(s)) &&
    s.otherTriggers.every((trigger) => isRuntimeTriggerType(trigger.type))
  );
}

export function scheduleValid(s: Schedule): boolean {
  if (s.kind === SCHEDULE_KIND.every) return parseIntervalMinutes(s.every) !== undefined;
  if (s.kind === SCHEDULE_KIND.event) {
    const lead = s.lead.trim();
    return s.event !== AUTOMATION_EVENT_TYPE.eventApproaching || !lead || /^\d+$/.test(lead);
  }
  if (s.kind === SCHEDULE_KIND.idle)
    return /^\d+$/.test(s.idleMinutes.trim()) && Number(s.idleMinutes) >= 1;
  if (s.kind === SCHEDULE_KIND.count) return /^\d+$/.test(s.everyN.trim()) && Number(s.everyN) >= 1;
  if (s.on) {
    return parseCalendarDay(s.on) !== undefined && !s.days;
  }
  return true;
}

export function triggerSummary(s: Schedule, nextRunAt?: string | null): string {
  const first = triggerHeadline(s, nextRunAt);
  return s.otherTriggers.length === 0 ? first : `${first} +${s.otherTriggers.length}`;
}

export const RUN_ONLY_IF_MAX = 300;

export function hasOldCondition(row: Schedule): boolean {
  return (
    row.kind === SCHEDULE_KIND.event &&
    (row.conditions.length > 0 || row.nestedCondition !== undefined)
  );
}

export const KEPT_CONDITION_KIND = {
  tooLong: "too_long",
  unreadable: "unreadable",
  sentence: "sentence"
} as const;

export type KeptCondition =
  | { readonly kind: typeof KEPT_CONDITION_KIND.sentence; readonly sentence: string }
  | { readonly kind: typeof KEPT_CONDITION_KIND.unreadable }
  | { readonly kind: typeof KEPT_CONDITION_KIND.tooLong };

export function keepOldCondition(sentence: string, old: AutomationOldCondition): KeptCondition {
  if (!old.readable) return { kind: "unreadable" };
  const current = sentence.trim();
  const joined = current === "" ? old.words : `${current}, and ${old.words}`;
  return joined.length > RUN_ONLY_IF_MAX
    ? { kind: "too_long" }
    : { kind: "sentence", sentence: joined };
}
