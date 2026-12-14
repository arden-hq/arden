import {
  CREDIT_BALANCE,
  PLAN_CREDITS,
  type PlanCredits,
  type PlanLimits,
  type PlanWindow
} from "@arden-hq/protocol/runs";
import {
  effectiveBackgroundLimitWire,
  KEEP_GOING,
  PLAN_STOP,
  type LimitSettingsWire,
  type PlanStop
} from "@arden-hq/protocol/settings";
import { isRecord } from "@arden-hq/std/json";
import { formatClock, formatDayWord } from "@arden-hq/std/time";

export function stopPercent(stop: PlanStop): number | null {
  return stop.kind === PLAN_STOP.at ? stop.percent : null;
}

export function planStop(percent: number | null): PlanStop {
  return percent === null ? { kind: PLAN_STOP.unlimited } : { kind: PLAN_STOP.at, percent };
}

function hasPlanCredits(credits: PlanCredits): boolean {
  return (
    credits.kind === PLAN_CREDITS.unlimited ||
    (credits.kind === PLAN_CREDITS.limited && credits.available)
  );
}

function tightestWindow(plan: PlanLimits | undefined, now: number): PlanWindow | undefined {
  return plan?.windows
    .filter((window) => Date.parse(window.resets_at) > now)
    .reduce<PlanWindow | undefined>(
      (tightest, window) =>
        tightest === undefined || window.used_percent > tightest.used_percent ? window : tightest,
      undefined
    );
}

export const CHAT_LIMIT_STATE_KIND = {
  stopped: "stopped",
  clear: "clear",
  usingCredits: "using_credits",
  low: "low",
  goingPast: "going_past",
  usedUp: "used_up"
} as const;

type Kind = typeof CHAT_LIMIT_STATE_KIND;

export type ChatLimitState =
  | { readonly kind: Kind["clear"] }
  | { readonly kind: Kind["low"]; readonly window: PlanWindow }
  | { readonly kind: Kind["stopped"]; readonly window: PlanWindow; readonly limit: number }
  | {
      readonly kind: Kind["usingCredits"];
      readonly window: PlanWindow;
      readonly credits: PlanCredits;
      readonly limit: number | null;
    }
  | {
      readonly kind: Kind["goingPast"];
      readonly window: PlanWindow;
      readonly limit: number;
      readonly until: string;
    }
  | { readonly kind: Kind["usedUp"]; readonly window: PlanWindow };

const LOW_PERCENT = 80;

export type ClosedLowLimitNotes = Readonly<Record<number, string>>;

export function isLowLimitNoteClosed(
  closed: ClosedLowLimitNotes,
  window: Pick<PlanWindow, "window_seconds">,
  now: number
): boolean {
  const resetsAt = closed[window.window_seconds];
  return resetsAt !== undefined && now < Date.parse(resetsAt);
}

export function decodeClosedLowLimitNotes(
  value: unknown,
  now: number
): ClosedLowLimitNotes | undefined {
  if (!isRecord(value)) return undefined;
  const notes: Record<number, string> = {};
  for (const [key, resetsAt] of Object.entries(value)) {
    const windowSeconds = Number(key);
    if (
      String(windowSeconds) === key &&
      Number.isSafeInteger(windowSeconds) &&
      windowSeconds > 0 &&
      typeof resetsAt === "string" &&
      now < Date.parse(resetsAt)
    ) {
      notes[windowSeconds] = resetsAt;
    }
  }
  return notes;
}

export function chatLimitState(
  plan: PlanLimits | undefined,
  settings: LimitSettingsWire | null,
  now: number
): ChatLimitState {
  const window = tightestWindow(plan, now);
  if (window === undefined) return { kind: "clear" };
  const credits: PlanCredits = plan?.credits ?? { kind: PLAN_CREDITS.unreported };
  if (window.used_percent >= 100 && !hasPlanCredits(credits)) return { kind: "used_up", window };
  const limit = settings === null ? null : stopPercent(settings.arden_limit);
  const until = settings?.keep_going.kind === KEEP_GOING.until ? settings.keep_going.until : null;
  const keepGoing = until !== null && Date.parse(until) > now;
  if (
    window.used_percent >= 100 &&
    credits.kind !== PLAN_CREDITS.unreported &&
    settings !== null &&
    (limit === null || keepGoing)
  )
    return { kind: "using_credits", window, credits, limit };
  if (limit !== null && window.used_percent >= limit) {
    return keepGoing && until !== null
      ? { kind: "going_past", window, limit, until }
      : { kind: "stopped", window, limit };
  }
  return window.used_percent >= LOW_PERCENT ? { kind: "low", window } : { kind: "clear" };
}

export function creditBalance(credits: PlanCredits): string {
  if (credits.kind === PLAN_CREDITS.unreported) return "Not reported";
  if (credits.kind === PLAN_CREDITS.unlimited) return "Unlimited";
  if (credits.balance.kind === CREDIT_BALANCE.unreported)
    return credits.available ? "Available" : "Unavailable";
  const amount = credits.balance.amount;
  if (amount > 0 && amount < 0.01) return "<0.01 credits";
  return `${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} credits`;
}

export function resetPhrase(iso: string, now: number): string {
  const at = new Date(iso);
  const day = formatDayWord(at, now);
  return `${day === "Today" ? "today" : day} at ${formatClock(at)}`;
}

export function windowName(window: Pick<PlanWindow, "window_seconds">): string {
  if (window.window_seconds >= 6 * 86_400) return "weekly";
  return `${Math.round(window.window_seconds / 3_600)}-hour`;
}

export function automationPlanHold(
  plan: PlanLimits | undefined,
  settings: LimitSettingsWire | null,
  automationId: string,
  now: number
): string | undefined {
  if (plan === undefined || settings === null) return undefined;
  const background = stopPercent(effectiveBackgroundLimitWire(settings));
  const own = stopPercent(
    settings.automation_limits[automationId]?.pause ?? { kind: PLAN_STOP.unlimited }
  );
  const limit = own === null || (background !== null && background < own) ? background : own;
  const blocking = plan.windows.filter(
    (window) =>
      Date.parse(window.resets_at) > now &&
      ((window.used_percent >= 100 && !hasPlanCredits(plan.credits)) ||
        (limit !== null && window.used_percent >= limit))
  );
  if (blocking.length === 0) return undefined;
  return blocking.reduce((last, window) => (window.resets_at > last ? window.resets_at : last), "");
}
