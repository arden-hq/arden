import { countOf, nounFor } from "@arden-hq/std/count";
import { parseIntervalMinutes } from "@arden-hq/protocol/automations";
import { wallClockWords } from "@arden-hq/std/time";
import { DAY_LABELS } from "@/lib/format/calendarWords";

export const INTERVAL_UNIT = { minutes: "minutes", hours: "hours", days: "days" } as const;
export type IntervalUnit = (typeof INTERVAL_UNIT)[keyof typeof INTERVAL_UNIT];

export interface Interval {
  readonly n: number;
  readonly unit: IntervalUnit;
}

const MINUTES_PER: Record<IntervalUnit, number> = { minutes: 1, hours: 60, days: 1_440 };
const UNIT_WORD: Record<IntervalUnit, string> = { minutes: "minute", hours: "hour", days: "day" };
export const INTERVAL_UNITS: readonly IntervalUnit[] = [
  INTERVAL_UNIT.minutes,
  INTERVAL_UNIT.hours,
  INTERVAL_UNIT.days
];

export const DAY_MINUTES = 1_440;
const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const EVERY_DAY: readonly number[] = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS: readonly number[] = [0, 1, 2, 3, 4];
const DAYS_SPEC: Readonly<Record<"daily" | "any" | "weekdays" | "weekends", string>> = {
  daily: "daily",
  any: "*",
  weekdays: "weekdays",
  weekends: "weekends"
};

export function intervalOf(every: string): Interval | undefined {
  const minutes = parseIntervalMinutes(every);
  if (minutes === undefined) return undefined;
  if (minutes % MINUTES_PER.days === 0) return { n: minutes / MINUTES_PER.days, unit: "days" };
  if (minutes % MINUTES_PER.hours === 0) return { n: minutes / MINUTES_PER.hours, unit: "hours" };
  return { n: minutes, unit: "minutes" };
}

export function unitWord(n: number, unit: IntervalUnit): string {
  return nounFor(n, UNIT_WORD[unit]);
}

export function everyPhrase(interval: Interval): string {
  return interval.n === 1
    ? `Every ${unitWord(1, interval.unit)}`
    : `Every ${countOf(interval.n, UNIT_WORD[interval.unit])}`;
}

export function parseDays(days: string): Set<number> {
  const value = days.trim().toLowerCase();
  if (!value || value === DAYS_SPEC.daily || value === DAYS_SPEC.any) return new Set(EVERY_DAY);
  if (value === DAYS_SPEC.weekdays) return new Set(WEEKDAYS);
  if (value === DAYS_SPEC.weekends) return new Set([5, 6]);
  const out = new Set<number>();
  for (const part of value.split(",")) {
    const index = DAY_NAMES.findIndex((name) => part.trim().startsWith(name));
    if (index >= 0) out.add(index);
  }
  return out.size > 0 ? out : new Set(EVERY_DAY);
}

export function serializeDays(days: ReadonlySet<number>): string {
  if (days.size === 7) return DAYS_SPEC.daily;
  if (days.size === 5 && WEEKDAYS.every((day) => days.has(day))) return DAYS_SPEC.weekdays;
  if (days.size === 2 && days.has(5) && days.has(6)) return DAYS_SPEC.weekends;
  return [...days]
    .sort((a, b) => a - b)
    .map((day) => DAY_NAMES[day])
    .join(",");
}

export function daysPhrase(days: string): string {
  const set = parseDays(days);
  if (set.size === 7) return "";
  const stored = serializeDays(set);
  if (stored === DAYS_SPEC.weekdays || stored === DAYS_SPEC.weekends) return stored;
  return [...set]
    .sort((a, b) => a - b)
    .map((day) => DAY_LABELS[day])
    .join(", ");
}

export function minuteOf(time: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return undefined;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return minute < DAY_MINUTES ? minute : undefined;
}

export function clockOf(minute: number): string {
  const wrapped = ((minute % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

export const clockWords = (minute: number): string => wallClockWords(clockOf(minute));

export const TIME_CADENCE_MODE = { every: "every", at: "at" } as const;

export type TimeCadence =
  | {
      readonly mode: typeof TIME_CADENCE_MODE.at;
      readonly at: string;
      readonly days: string;
      readonly on: string;
    }
  | {
      readonly mode: typeof TIME_CADENCE_MODE.every;
      readonly every: string;
      readonly days: string;
      readonly start: string;
      readonly end: string;
    };

export function fireMinutes(cadence: TimeCadence, anchor?: number): number[] {
  if (cadence.mode === TIME_CADENCE_MODE.at) {
    const at = minuteOf(cadence.at);
    return at === undefined ? [] : [at];
  }
  const interval = intervalOf(cadence.every);
  if (interval === undefined || interval.unit === INTERVAL_UNIT.days) return [];
  const step = interval.n * MINUTES_PER[interval.unit];
  const allDay = !cadence.start && !cadence.end;
  const from = allDay ? 0 : (minuteOf(cadence.start) ?? 0);
  const to = allDay ? DAY_MINUTES : (minuteOf(cadence.end) ?? DAY_MINUTES);
  const first = allDay ? (anchor ?? 0) % step : from;
  const out: number[] = [];
  for (let minute = first; minute < to; minute += step) if (minute >= from) out.push(minute);
  return out;
}

export interface FireSentence {
  readonly before: string;
  readonly strong: string;
  readonly after: string;
}

export function fireSentence(cadence: TimeCadence, anchor?: number): FireSentence {
  if (cadence.mode === TIME_CADENCE_MODE.at) {
    if (cadence.on)
      return {
        before: `Runs once on ${cadence.on}, at `,
        strong: wallClockWords(cadence.at),
        after: "."
      };
    if (!cadence.days.trim())
      return { before: "Runs once, at ", strong: wallClockWords(cadence.at), after: "." };
    return {
      before: `Runs once ${onDays(cadence.days)}, at `,
      strong: wallClockWords(cadence.at),
      after: "."
    };
  }
  const interval = intervalOf(cadence.every);
  if (interval?.unit === INTERVAL_UNIT.days) {
    return {
      before: `Runs every ${countOf(interval.n, "day")}, counted from the last run.`,
      strong: "",
      after: ""
    };
  }
  const fires = fireMinutes(cadence, anchor);
  if (fires.length === 0) return { before: "Never fires in this window.", strong: "", after: "" };
  const last = fires.at(-1) ?? 0;
  const list =
    fires.length <= 6
      ? fires.map(clockWords).join(", ")
      : `${fires.slice(0, 4).map(clockWords).join(", ")} … ${clockWords(last)}`;
  return {
    before: "Runs ",
    strong: countOf(fires.length, "time"),
    after: ` a day ${onDays(cadence.days)}: ${list}.`
  };
}

function onDays(days: string): string {
  const phrase = daysPhrase(days);
  return phrase ? `on ${phrase}` : "every day";
}

export const INTERVAL_UNIT_SUFFIX: Record<IntervalUnit, string> = {
  minutes: "m",
  hours: "h",
  days: "d"
};
export const INTERVAL_UNIT_BY_SUFFIX: Record<string, IntervalUnit> = {
  m: "minutes",
  h: "hours",
  d: "days"
};
