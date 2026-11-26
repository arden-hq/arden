import { formatDayWord, parseCalendarDay, wallClockWords } from "@arden-hq/std/time";
import { countOf } from "@arden-hq/std/count";
import { appEventLabel } from "@/domain/automation/appEvents";
import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  APP_EVENT,
  LEAD_EVENT,
  TRIGGER_INPUT,
  TRIGGER_STATE,
  parseIntervalMinutes,
  type AutomationComparisonCondition,
  type AutomationCondition,
  type AutomationConditionOperator,
  type AutomationEventType,
  type AutomationOldCondition,
  type AutomationTrigger,
  type AutomationTriggerEdit,
  type AutomationTriggerInput,
  type AutomationTriggerSpec,
  type EventLead,
  type IntervalWindow,
  type McpEventSelector,
  type OldEventCondition,
  type RunOnlyIf,
  type TimeTriggerSchedule
} from "@arden-hq/protocol/automations";
import type { JsonValue } from "@arden-hq/protocol";
import { daysPhrase, everyPhrase, intervalOf, INTERVAL_UNIT } from "@/domain/automation/cadence";
import {
  AUTOMATION_CONDITION_KIND,
  AUTOMATION_CONDITION_OPERATOR,
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_TRIGGER_TYPE
} from "@/lib/protocolValues/automations";

export type ConditionOperand =
  | { readonly given: false }
  | { readonly given: true; readonly value: JsonValue };

export interface ConditionRow {
  readonly kind: typeof AUTOMATION_CONDITION_KIND.compare;
  readonly field: string;
  readonly op: AutomationConditionOperator;
  readonly operand: ConditionOperand;
}

const NO_OPERAND: ConditionOperand = { given: false };

export const givenOperand = (value: JsonValue): ConditionOperand => ({ given: true, value });

export const shownOperand = (operand: ConditionOperand): JsonValue =>
  operand.given ? operand.value : null;

export const SCHEDULE_KIND = {
  at: "at",
  every: "every",
  event: "event",
  idle: "idle",
  count: "count"
} as const;
type ScheduleKind = (typeof SCHEDULE_KIND)[keyof typeof SCHEDULE_KIND];
const DEFAULT_EVENT_TYPE: AutomationEventType = "wiki.changed";

export type ListedTrigger = AutomationTrigger | AutomationTriggerSpec;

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
  otherTriggers: ListedTrigger[];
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
  condition: AutomationCondition
): Pick<Schedule, "conditions" | "nestedCondition"> {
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

function oldConditionToForm(
  condition: OldEventCondition
): Pick<Schedule, "conditions" | "nestedCondition"> {
  return condition.kind === TRIGGER_STATE.old
    ? conditionToForm(condition.condition)
    : { conditions: [], nestedCondition: null };
}

function conditionRow(entry: AutomationComparisonCondition): ConditionRow {
  return {
    kind: entry.kind,
    field: entry.field,
    op: entry.op,
    operand:
      entry.op === AUTOMATION_CONDITION_OPERATOR.exists ? NO_OPERAND : givenOperand(entry.value)
  };
}

function comparisonOf(row: ConditionRow): AutomationComparisonCondition {
  const shown = shownOperand(row.operand);
  if (row.op === AUTOMATION_CONDITION_OPERATOR.exists) {
    return { kind: row.kind, field: row.field, op: row.op };
  }
  if (row.op === AUTOMATION_CONDITION_OPERATOR.in) {
    return {
      kind: row.kind,
      field: row.field,
      op: row.op,
      value: Array.isArray(shown) ? shown : []
    };
  }
  return { kind: row.kind, field: row.field, op: row.op, value: shown };
}

function conditionFromForm(schedule: Schedule): OldEventCondition {
  if (schedule.nestedCondition !== null) {
    return { kind: TRIGGER_STATE.old, condition: schedule.nestedCondition };
  }
  const conditions = schedule.conditions
    .filter((row) => row.field.trim() && row.op)
    .map(comparisonOf);
  const [only, ...rest] = conditions;
  if (only === undefined) return { kind: TRIGGER_STATE.none };
  return {
    kind: TRIGGER_STATE.old,
    condition: rest.length === 0 ? only : { kind: AUTOMATION_CONDITION_KIND.and, conditions }
  };
}

function isComparison(condition: AutomationCondition): condition is AutomationComparisonCondition {
  return condition.kind === AUTOMATION_CONDITION_KIND.compare;
}

function scheduleFromTime(base: Schedule, schedule: TimeTriggerSchedule): Schedule {
  switch (schedule.kind) {
    case TRIGGER_STATE.interval:
      return {
        ...base,
        kind: SCHEDULE_KIND.every,
        every: schedule.every,
        days: schedule.days.kind === TRIGGER_STATE.days ? schedule.days.days : "",
        start:
          schedule.window.kind === TRIGGER_STATE.from ||
          schedule.window.kind === TRIGGER_STATE.between
            ? schedule.window.start
            : "",
        end:
          schedule.window.kind === TRIGGER_STATE.until ||
          schedule.window.kind === TRIGGER_STATE.between
            ? schedule.window.end
            : ""
      };
    case TRIGGER_STATE.daily:
      return { ...base, kind: SCHEDULE_KIND.at, at: schedule.at, days: schedule.days };
    case TRIGGER_STATE.once:
      return { ...base, kind: SCHEDULE_KIND.at, at: schedule.at, on: schedule.on, days: "" };
    case TRIGGER_STATE.next:
      return { ...base, kind: SCHEDULE_KIND.at, at: schedule.at, days: "" };
  }
}

export function scheduleFromTrigger(t: AutomationTrigger | AutomationTriggerSpec): Schedule {
  const base = { ...DEFAULT_SCHEDULE, id: "id" in t ? t.id : null };
  switch (t.type) {
    case AUTOMATION_TRIGGER_TYPE.time:
      return scheduleFromTime(base, t.schedule);
    case AUTOMATION_TRIGGER_TYPE.event:
      return {
        ...base,
        kind: SCHEDULE_KIND.event,
        event: t.event_type,
        lead:
          t.event_type === AUTOMATION_EVENT_TYPE.eventApproaching &&
          t.lead.kind === TRIGGER_STATE.minutes
            ? String(t.lead.minutes)
            : "",
        mcpEvent:
          t.event_type === AUTOMATION_EVENT_TYPE.mcpEvent
            ? {
                server: t.mcp_event.server,
                event: t.mcp_event.event,
                arguments: t.mcp_event.arguments
              }
            : null,
        ...oldConditionToForm(t.condition),
        runOnlyIf: t.run_only_if.kind === TRIGGER_STATE.sentence ? t.run_only_if.sentence : ""
      };
    case AUTOMATION_TRIGGER_TYPE.idle:
      return { ...base, kind: SCHEDULE_KIND.idle, idleMinutes: String(t.idle_minutes) };
    case AUTOMATION_TRIGGER_TYPE.count:
      return { ...base, kind: SCHEDULE_KIND.count, everyN: String(t.every_n) };
  }
}

function editOf(spec: AutomationTriggerSpec): AutomationTriggerEdit {
  if (spec.type === AUTOMATION_TRIGGER_TYPE.event && spec.event_type === APP_EVENT) {
    return { ...spec, mcp_event: { kind: TRIGGER_STATE.chosen, ...spec.mcp_event } };
  }
  return spec;
}

export function triggerFromSchedule(s: Schedule): AutomationTriggerInput {
  const spec = triggerSpecFromSchedule(s);
  return s.id === null
    ? { kind: TRIGGER_INPUT.new, trigger: spec }
    : { kind: TRIGGER_INPUT.edit, id: s.id, trigger: editOf(spec) };
}

export function listedTriggerOf(row: Schedule): ListedTrigger {
  const spec = triggerSpecFromSchedule(row);
  return row.id === null ? spec : { ...spec, id: row.id };
}

export function listedTriggerInput(t: ListedTrigger): AutomationTriggerInput {
  return triggerFromSchedule(scheduleFromTrigger(t));
}

export function listedTriggerSpec(t: ListedTrigger): AutomationTriggerSpec {
  return triggerSpecFromSchedule(scheduleFromTrigger(t));
}

function eventLeadOf(s: Schedule): EventLead {
  const lead = s.lead.trim();
  return lead
    ? { kind: TRIGGER_STATE.minutes, minutes: Number(lead) }
    : { kind: TRIGGER_STATE.default };
}

function runOnlyIfOf(s: Schedule): RunOnlyIf {
  const sentence = s.runOnlyIf.trim();
  return sentence ? { kind: TRIGGER_STATE.sentence, sentence } : { kind: TRIGGER_STATE.any_event };
}

const NO_APP_EVENT: McpEventSelector = { server: "", event: "", arguments: {} };

function eventSpecOf(s: Schedule): AutomationTriggerSpec {
  const filters = { run_only_if: runOnlyIfOf(s), condition: conditionFromForm(s) };
  const type = AUTOMATION_TRIGGER_TYPE.event;
  if (s.event === LEAD_EVENT)
    return { type, event_type: s.event, lead: eventLeadOf(s), ...filters };
  if (s.event === APP_EVENT) {
    return { type, event_type: s.event, mcp_event: s.mcpEvent ?? NO_APP_EVENT, ...filters };
  }
  return { type, event_type: s.event, ...filters };
}

function timeScheduleOf(s: Schedule): TimeTriggerSchedule {
  const days = s.days.trim();
  if (s.kind === SCHEDULE_KIND.every) {
    return {
      kind: TRIGGER_STATE.interval,
      every: s.every.trim(),
      days: days ? { kind: TRIGGER_STATE.days, days } : { kind: TRIGGER_STATE.every_day },
      window: windowOf(s)
    };
  }
  if (s.on) return { kind: TRIGGER_STATE.once, at: s.at, on: s.on };
  return days
    ? { kind: TRIGGER_STATE.daily, at: s.at, days }
    : { kind: TRIGGER_STATE.next, at: s.at };
}

function windowOf(s: Schedule): IntervalWindow {
  if (s.start && s.end) return { kind: TRIGGER_STATE.between, start: s.start, end: s.end };
  if (s.start) return { kind: TRIGGER_STATE.from, start: s.start };
  if (s.end) return { kind: TRIGGER_STATE.until, end: s.end };
  return { kind: TRIGGER_STATE.all_day };
}

export function triggerSpecFromSchedule(s: Schedule): AutomationTriggerSpec {
  if (s.kind === SCHEDULE_KIND.idle) {
    return { type: AUTOMATION_TRIGGER_TYPE.idle, idle_minutes: Number(s.idleMinutes) };
  }
  if (s.kind === SCHEDULE_KIND.count) {
    return { type: AUTOMATION_TRIGGER_TYPE.count, every_n: Number(s.everyN) };
  }
  if (s.kind === SCHEDULE_KIND.event) return eventSpecOf(s);
  return { type: AUTOMATION_TRIGGER_TYPE.time, schedule: timeScheduleOf(s) };
}

function relativeDay(iso: string, now: Date): string | null {
  const then = new Date(iso);
  return Number.isNaN(then.getTime()) ? null : formatDayWord(then, now);
}

export function scheduleLabel(s: Schedule, nextRunAt?: string | null): string {
  if (s.kind !== SCHEDULE_KIND.event) return triggerHeadline(s, nextRunAt);
  const conditionCount =
    s.nestedCondition === null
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

export function triggerKind(s: Schedule): AutomationTriggerSpec["type"] {
  return s.kind === SCHEDULE_KIND.at || s.kind === SCHEDULE_KIND.every
    ? AUTOMATION_TRIGGER_TYPE.time
    : s.kind;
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
    row.kind === SCHEDULE_KIND.event && (row.conditions.length > 0 || row.nestedCondition !== null)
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
