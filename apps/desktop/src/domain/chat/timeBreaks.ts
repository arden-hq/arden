import {
  DAY_WORD,
  formatClock,
  localDayOf,
  machineTimeZone,
  type ClockOptions
} from "@arden-hq/std/time";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import type { SenderRun } from "@/domain/chat/senderRuns";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";

const DAY_MS = 86_400_000;
export const CHAT_TIME_BREAK_GAP_MS = 60 * 60_000;

const dateFormats = new Map<string, Intl.DateTimeFormat>();

function cachedDateFormat(
  kind: "sameYear" | "otherYear",
  options: ClockOptions
): Intl.DateTimeFormat {
  const key = `${kind}|${String(options.locale)}|${options.timeZone ?? ""}`;
  const existing = dateFormats.get(key);
  if (existing !== undefined) return existing;
  const zone = options.timeZone === undefined ? {} : { timeZone: options.timeZone };
  const format = new Intl.DateTimeFormat(options.locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(kind === "otherYear" ? { year: "numeric" } : {}),
    ...zone
  });
  dateFormats.set(key, format);
  return format;
}

function calendarDayNumber(dayKey: string): number {
  const [year, month, day] = dayKey.split("-").map(Number);
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) / DAY_MS;
}

export function localDayStartMs(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatChatTimeBreak(
  at: number,
  now: number = Date.now(),
  options: ClockOptions = {}
): string {
  if (!Number.isFinite(at) || at <= 0) return "";
  const timeZone = options.timeZone ?? machineTimeZone();
  const atDay = localDayOf(at, timeZone);
  const nowDay = localDayOf(now, timeZone);
  const days = calendarDayNumber(atDay) - calendarDayNumber(nowDay);
  const clock = formatClock(at, options);
  if (days === 0) return `${DAY_WORD.today} ${clock}`;
  if (days === -1) return `${DAY_WORD.yesterday} ${clock}`;
  if (days === 1) return `${DAY_WORD.tomorrow} ${clock}`;
  const sameYear = atDay.slice(0, 4) === nowDay.slice(0, 4);
  return `${cachedDateFormat(sameYear ? "sameYear" : "otherYear", options).format(at)} ${clock}`;
}

function validStamp(value: number | null | undefined): number | undefined {
  return value != null && Number.isFinite(value) && value > 0 ? value : undefined;
}

function runTimeSpan(
  run: SenderRun,
  segments: readonly MessageSegment[],
  display: ReadonlyMap<string, Pick<TranscriptDisplayMeta, "groupMark">>
): { readonly start: number; readonly end: number } | undefined {
  let start: number | undefined;
  let end: number | undefined;
  for (const index of run.indexes) {
    const segment = segments[index];
    if (segment === undefined) continue;
    for (const id of [segment.userId, segment.turnId, ...segment.childIds]) {
      if (id === null) continue;
      const mark = display.get(id)?.groupMark;
      if (mark === undefined) continue;
      const at = validStamp(mark.at);
      if (at !== undefined) {
        if (start === undefined) start = at;
        end = end === undefined ? at : Math.max(end, at);
      }
      const until = validStamp(mark.until);
      if (until !== undefined) {
        if (start === undefined) start = until;
        end = end === undefined ? until : Math.max(end, until);
      }
    }
  }
  if (start === undefined || end === undefined) return undefined;
  return { start, end };
}

export function chatTimeBreaks(
  {
    runs,
    segments,
    display
  }: {
    readonly runs: readonly SenderRun[];
    readonly segments: readonly MessageSegment[];
    readonly display: ReadonlyMap<string, Pick<TranscriptDisplayMeta, "groupMark">>;
  },
  gapMs: number = CHAT_TIME_BREAK_GAP_MS,
  timeZone: string = machineTimeZone()
): ReadonlyMap<string, number> {
  const breaks = new Map<string, number>();
  let previousEnd: number | undefined;
  let previousDay: string | undefined;

  for (const run of runs) {
    const span = runTimeSpan(run, segments, display);
    if (span === undefined) continue;
    const startDay = localDayOf(span.start, timeZone);
    if (
      previousEnd === undefined ||
      startDay !== previousDay ||
      span.start - previousEnd >= gapMs
    ) {
      breaks.set(run.key, span.start);
    }
    if (previousEnd === undefined || span.end >= previousEnd) {
      previousEnd = span.end;
      previousDay = localDayOf(span.end, timeZone);
    }
  }

  return breaks;
}
