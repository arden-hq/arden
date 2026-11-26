import {
  dayWordsInSentence,
  formatClock,
  formatDayClock,
  localDayOf,
  machineTimeZone
} from "@arden-hq/std/time";
import type { Automation } from "@/api/types";
import { automationState } from "@arden-hq/protocol/automations";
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
import { AUTOMATION_STATE } from "@/lib/protocolValues/automations";

const AUTOMATION_BLOCKED = "blocked";
const AUTOMATION_FAILED = "failed";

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

interface HomeUnchanged {
  readonly automation: Automation;
  readonly reason: string;
}

export interface HomeModel {
  readonly tiles: ReadonlyArray<HomeTile>;
  readonly unchanged: ReadonlyArray<HomeUnchanged>;
}

const MIN = 60_000;
const IDLE_ACTIVITY: Automation["activity"] = { kind: "idle" };

const isFailing = (a: Automation): boolean => a.enabled && latestFailed(a);

export const isBlocked = (a: Automation): boolean => automationState(a) === AUTOMATION_BLOCKED;
export const latestFailed = (a: Automation): boolean => automationState(a) === AUTOMATION_FAILED;

const needingALook = (automations: ReadonlyArray<Automation>): Automation[] =>
  automations.filter((a) => isFailing(a) || isBlocked(a));

const isRunning = (a: Automation): boolean => runningSince(a) !== null;

const needsAttention = (a: Automation): boolean => waitingOn(a) !== null;

const isIdle = (a: Automation): boolean =>
  a.enabled && runningSince(a) === null && lastRunAt(a) === null;

function wroteSince(a: Automation, seenAt: number): boolean {
  const ranAt = lastRunAt(a);
  if (lastResultText(a) === null || ranAt === null) return false;
  const left = automationState({
    activity: IDLE_ACTIVITY,
    recent_statuses: a.recent_statuses,
    last_run: a.last_run
  });
  if (left === AUTOMATION_STATE.failed || left === AUTOMATION_STATE.blocked) return false;
  const at = Date.parse(ranAt);
  return Number.isFinite(at) && at > seenAt;
}

function nextDue(
  automations: ReadonlyArray<Automation>,
  now: number
): { readonly automation: Automation; readonly dueAt: string } | null {
  let best: { readonly automation: Automation; readonly dueAt: string } | null = null;
  let bestAt = Infinity;
  for (const a of automations) {
    const dueAt = nextRunAt(a);
    if (!a.enabled || dueAt === null) continue;
    const at = Date.parse(dueAt);
    if (!Number.isFinite(at) || at < now - MIN) continue;
    if (at < bestAt) {
      best = { automation: a, dueAt };
      bestAt = at;
    }
  }
  return best;
}

function countdown(iso: string, now: number): { numeral: string; unit: string } {
  const left = Math.max(0, Date.parse(iso) - now);
  const minutes = Math.round(left / MIN);
  if (minutes < 60) return { numeral: String(minutes), unit: "min" };
  const hours = Math.round(minutes / 60);
  return { numeral: String(hours), unit: hours === 1 ? "hour" : "hours" };
}

function sameLocalDay(at: number, now: number): boolean {
  const zone = machineTimeZone();
  return localDayOf(at, zone) === localDayOf(now, zone);
}

export function dueLine(iso: string, now: number): string {
  const at = Date.parse(iso);
  return sameLocalDay(at, now)
    ? `at ${formatClock(at)}`
    : dayWordsInSentence(formatDayClock(at, now));
}

export function triggerLine(a: Automation): string {
  const t = a.triggers[0];
  if (t) return a.triggers.map((x) => formatTrigger(x)).join(", ");
  return "no trigger";
}

export function runningFor(a: Automation, now: number): string {
  const since = runningSince(a);
  if (since === null) return "running";
  const m = Math.max(0, Math.round((now - Date.parse(since)) / MIN));
  return m < 1 ? "just started" : `running for ${m} min`;
}

function unchangedReason(a: Automation): string {
  if (!a.enabled) return pausedLine(a);
  const ranAt = lastRunAt(a);
  if (ranAt !== null) return `ran ${formatRelativeFromNow(ranAt)}`;
  const dueAt = nextRunAt(a);
  if (dueAt !== null) return `due ${formatRelativeFromNow(dueAt)}`;
  return "no trigger";
}

function failingUnit(count: number, blocked: boolean): string {
  if (blocked) return count === 1 ? "needs a look" : "need a look";
  return count === 1 ? "failure" : "failures";
}

export function deriveHome(
  automations: ReadonlyArray<Automation>,
  seenAt: number,
  now: number
): HomeModel {
  const tiles: HomeTile[] = [];
  const placed = new Set<string>();

  const waiting = automations.filter(needsAttention);
  const needs = waiting[0];
  if (needs) {
    tiles.push({
      tag: "needs",
      weight: 3,
      automation: needs,
      numeral: String(waiting.length),
      unit: waiting.length === 1 ? "request" : "requests",
      members: waiting
    });
    waiting.forEach((a) => placed.add(a.task_id));
  }

  const failing = needingALook(automations);
  const bad = failing[0];
  if (bad) {
    const count = failing.length;
    tiles.push({
      tag: "failing",
      weight: 3,
      automation: bad,
      numeral: String(count),
      unit: failingUnit(count, failing.some(isBlocked)),
      members: failing
    });
    failing.forEach((a) => placed.add(a.task_id));
  }

  const next = nextDue(automations, now);
  if (next) {
    const { numeral, unit } = countdown(next.dueAt, now);
    tiles.push({
      tag: "next",
      weight: bad || needs ? 2 : 3,
      automation: next.automation,
      numeral,
      unit,
      members: [next.automation]
    });
    placed.add(next.automation.task_id);
  }

  const fresh = automations.filter((a) => wroteSince(a, seenAt));
  if (fresh.length) {
    tiles.push({
      tag: "new",
      weight: 2,
      automation: fresh[0] as Automation,
      numeral: String(fresh.length),
      unit: "written",
      members: fresh
    });
    fresh.forEach((a) => placed.add(a.task_id));
  }

  automations
    .filter((a) => isRunning(a) && !needsAttention(a))
    .forEach((a) => {
      tiles.push({ tag: "now", weight: 1, automation: a, members: [a] });
      placed.add(a.task_id);
    });

  automations.filter(isIdle).forEach((a) => {
    tiles.push({ tag: "still", weight: 1, automation: a, members: [a] });
    placed.add(a.task_id);
  });

  const unchanged = automations
    .filter((a) => !placed.has(a.task_id))
    .map((a) => ({ automation: a, reason: unchangedReason(a) }));

  return { tiles, unchanged };
}

export function sinceLabel(seenAt: number, now: number): string {
  if (!sameLocalDay(seenAt, now)) {
    return `since ${dayWordsInSentence(formatDayClock(seenAt, now))}`;
  }
  return seenAt === startOfToday(now) ? "since midnight" : `since ${formatClock(seenAt)}`;
}

export function startOfToday(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

interface PackedTile<T> {
  readonly tile: T;
  readonly cols: number;
  readonly rows: number;
}
export interface PackedRow<T> {
  readonly kind: "hero" | "medium" | "small";
  readonly tiles: ReadonlyArray<PackedTile<T>>;
}

export function packRows<T extends { readonly weight: 1 | 2 | 3 }>(
  tiles: ReadonlyArray<T>
): PackedRow<T>[] {
  const big = tiles.filter((t) => t.weight === 3);
  const mediums = tiles.filter((t) => t.weight === 2);
  const smalls = tiles.filter((t) => t.weight === 1);
  const rows: PackedRow<T>[] = [];
  const share = (items: ReadonlyArray<T>, kind: "medium" | "small", perRow: number) => {
    for (let i = 0; i < items.length; i += perRow) {
      const slice = items.slice(i, i + perRow);
      rows.push({ kind, tiles: slice.map((tile) => ({ tile, cols: 12 / slice.length, rows: 1 })) });
    }
  };
  let rest = mediums;
  for (const hero of big) {
    const side = rest.slice(0, 2);
    rest = rest.slice(side.length);
    if (side.length === 0) rows.push({ kind: "hero", tiles: [{ tile: hero, cols: 12, rows: 1 }] });
    else
      rows.push({
        kind: "hero",
        tiles: [
          { tile: hero, cols: 8, rows: 2 },
          ...side.map((tile) => ({ tile, cols: 4, rows: side.length === 1 ? 2 : 1 }))
        ]
      });
  }
  share(rest, "medium", 3);
  share(smalls, "small", 4);
  return rows;
}

export const HEADLINE_WIDTH = 72;

export function runsLine(statuses: ReadonlyArray<string>): string {
  const words: Readonly<Record<string, string>> = { completed: "ok", interrupted: "stopped" };
  const word = (st: string) => words[st] ?? st;
  const groups: { word: string; n: number }[] = [];
  for (const st of [...statuses].reverse()) {
    const w = word(st);
    const last = groups[groups.length - 1];
    if (last && last.word === w) last.n += 1;
    else groups.push({ word: w, n: 1 });
  }
  return groups.map((g) => (g.n > 1 ? `${g.n} ${g.word}` : g.word)).join(", then ");
}
