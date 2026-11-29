import { automationState } from "@arden-hq/protocol/automations";
import {
  dayWordsInSentence,
  formatClock,
  formatDayClock,
  localDayOf,
  machineTimeZone
} from "@arden-hq/std/time";
import type { Automation } from "@/api/types";
import { formatTrigger } from "@/domain/automation/agentRun";
import {
  lastResultText,
  lastRunAt,
  nextRunAt,
  runningSince,
  waitingOn
} from "@/domain/automation/automationFacts";
import { pausedLine } from "@/domain/automation/automationOutcome";
import { formatRelativeFromNow } from "@/lib/format/format";

export const HOME_TAG = {
  failing: "failing",
  needs: "needs",
  next: "next",
  new: "new",
  now: "now",
  still: "still"
} as const;
export type HomeTag = (typeof HOME_TAG)[keyof typeof HOME_TAG];

export interface HomeTile {
  readonly tag: HomeTag;
  readonly weight: 1 | 2 | 3;
  readonly automation: Automation;
  readonly numeral?: string;
  readonly unit?: string;
  readonly members: ReadonlyArray<Automation>;
}

export const HEADLINE_WIDTH = 72;
const MIN = 60_000;
const IDLE_ACTIVITY: Automation["activity"] = { kind: "idle" };

export const isBlocked = (a: AutomationFacts): boolean => automationState(a) === "blocked";
type AutomationFacts = Pick<Automation, "activity" | "recent_statuses" | "last_run">;

export interface FailingWords {
  readonly status: string;
  readonly when: string | null;
}

export const failingWords = (a: AutomationFacts): FailingWords => ({
  status: isBlocked(a) ? "Blocked" : "Failed",
  when: a.last_run.kind === "ran" ? formatRelativeFromNow(a.last_run.at) : null
});

export const latestFailed = (a: Automation): boolean => automationState(a) === "failed";

const sameLocalDay = (at: number, now: number) =>
  localDayOf(at, machineTimeZone()) === localDayOf(now, machineTimeZone());

export const startOfToday = (now: number): number => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export const dueLine = (iso: string, now: number): string => {
  const at = Date.parse(iso);
  return sameLocalDay(at, now)
    ? `at ${formatClock(at)}`
    : dayWordsInSentence(formatDayClock(at, now));
};

export const triggerLine = (a: Automation): string =>
  a.triggers.length ? a.triggers.map(formatTrigger).join(", ") : "no trigger";

export const runningFor = (a: Automation, now: number): string => {
  const since = runningSince(a);
  if (since === null) return "running";
  const m = Math.max(0, Math.round((now - Date.parse(since)) / MIN));
  return m < 1 ? "just started" : `running for ${m} min`;
};

export const sinceLabel = (seenAt: number, now: number): string => {
  if (!sameLocalDay(seenAt, now)) return `since ${dayWordsInSentence(formatDayClock(seenAt, now))}`;
  return seenAt === startOfToday(now) ? "since midnight" : `since ${formatClock(seenAt)}`;
};

export function runsLine(statuses: ReadonlyArray<string>): string {
  const words: Readonly<Record<string, string>> = { completed: "ok", interrupted: "stopped" };
  const groups: { word: string; n: number }[] = [];
  for (const st of [...statuses].reverse()) {
    const word = words[st] ?? st;
    const last = groups.at(-1);
    if (last?.word === word) last.n += 1;
    else groups.push({ word, n: 1 });
  }
  return groups.map((g) => (g.n > 1 ? `${g.n} ${g.word}` : g.word)).join(", then ");
}

function wroteSince(a: Automation, seenAt: number): boolean {
  const ranAt = lastRunAt(a);
  if (lastResultText(a) === null || ranAt === null) return false;
  const left = automationState({
    activity: IDLE_ACTIVITY,
    recent_statuses: a.recent_statuses,
    last_run: a.last_run
  });
  if (left === "failed" || left === "blocked") return false;
  const at = Date.parse(ranAt);
  return Number.isFinite(at) && at > seenAt;
}

export function deriveHome(
  automations: ReadonlyArray<Automation>,
  seenAt: number,
  now: number
): {
  tiles: HomeTile[];
  unchanged: { automation: Automation; reason: string }[];
} {
  const tiles: HomeTile[] = [];
  const placed = new Set<string>();
  const place = (tile: HomeTile) => {
    tiles.push(tile);
    tile.members.forEach((a) => placed.add(a.task_id));
  };

  const waiting = automations.filter((a) => waitingOn(a) !== null);
  if (waiting[0]) {
    place({
      tag: "needs",
      weight: 3,
      automation: waiting[0],
      numeral: String(waiting.length),
      unit: waiting.length === 1 ? "request" : "requests",
      members: waiting
    });
  }

  const failing = automations.filter((a) => (a.enabled && latestFailed(a)) || isBlocked(a));
  if (failing[0]) {
    const blocked = failing.some(isBlocked);
    let unit: string;
    if (blocked) unit = failing.length === 1 ? "needs a look" : "need a look";
    else unit = failing.length === 1 ? "failure" : "failures";
    place({
      tag: "failing",
      weight: 3,
      automation: failing[0],
      numeral: String(failing.length),
      unit,
      members: failing
    });
  }

  let next: { automation: Automation; dueAt: string; at: number } | null = null;
  for (const a of automations) {
    const dueAt = nextRunAt(a);
    if (!a.enabled || dueAt === null) continue;
    const at = Date.parse(dueAt);
    if (Number.isFinite(at) && at >= now - MIN && (!next || at < next.at))
      next = { automation: a, dueAt, at };
  }
  if (next) {
    const mins = Math.round(Math.max(0, next.at - now) / MIN);
    const hours = Math.round(mins / 60);
    let unit = "hours";
    if (mins < 60) unit = "min";
    else if (hours === 1) unit = "hour";
    place({
      tag: "next",
      weight: failing[0] || waiting[0] ? 2 : 3,
      automation: next.automation,
      numeral: String(mins < 60 ? mins : hours),
      unit,
      members: [next.automation]
    });
  }

  const fresh = automations.filter((a) => wroteSince(a, seenAt));
  if (fresh[0]) {
    place({
      tag: "new",
      weight: 2,
      automation: fresh[0],
      numeral: String(fresh.length),
      unit: "written",
      members: fresh
    });
  }

  for (const a of automations) {
    if (runningSince(a) !== null && waitingOn(a) === null)
      place({ tag: "now", weight: 1, automation: a, members: [a] });
    else if (a.enabled && runningSince(a) === null && lastRunAt(a) === null)
      place({ tag: "still", weight: 1, automation: a, members: [a] });
  }

  const unchanged = automations
    .filter((a) => !placed.has(a.task_id))
    .map((a) => {
      const ran = lastRunAt(a);
      const due = nextRunAt(a);
      let reason = "no trigger";
      if (!a.enabled) reason = pausedLine(a);
      else if (ran !== null) reason = `ran ${formatRelativeFromNow(ran)}`;
      else if (due !== null) reason = `due ${formatRelativeFromNow(due)}`;
      return { automation: a, reason };
    });

  return { tiles, unchanged };
}

export function packRows<T extends { readonly weight: 1 | 2 | 3 }>(
  tiles: ReadonlyArray<T>
): {
  readonly kind: "hero" | "medium" | "small";
  readonly tiles: ReadonlyArray<{ readonly tile: T; readonly cols: number; readonly rows: number }>;
}[] {
  const big = tiles.filter((t) => t.weight === 3);
  let rest = tiles.filter((t) => t.weight === 2);
  const smalls = tiles.filter((t) => t.weight === 1);
  const rows: {
    readonly kind: "hero" | "medium" | "small";
    readonly tiles: ReadonlyArray<{
      readonly tile: T;
      readonly cols: number;
      readonly rows: number;
    }>;
  }[] = [];

  for (const hero of big) {
    const side = rest.slice(0, 2);
    rest = rest.slice(side.length);
    rows.push({
      kind: "hero",
      tiles: side.length
        ? [
            { tile: hero, cols: 8, rows: 2 },
            ...side.map((tile) => ({ tile, cols: 4, rows: side.length === 1 ? 2 : 1 }))
          ]
        : [{ tile: hero, cols: 12, rows: 1 }]
    });
  }
  for (const [items, kind, perRow] of [
    [rest, "medium", 3],
    [smalls, "small", 4]
  ] as const) {
    for (let i = 0; i < items.length; i += perRow) {
      const slice = items.slice(i, i + perRow);
      rows.push({ kind, tiles: slice.map((tile) => ({ tile, cols: 12 / slice.length, rows: 1 })) });
    }
  }
  return rows;
}
