import {
  hasPlanCredits,
  type PlanCredits,
  type PlanLimits,
  type PlanWindow
} from "@arden-hq/protocol/runs";
import { effectiveBackgroundLimit, type LimitSettings } from "@arden-hq/protocol/settings";
import { formatClock, formatDayWord } from "@arden-hq/std/time";

function tightestWindow(plan: PlanLimits | undefined, now: number): PlanWindow | undefined {
  return plan?.windows
    .filter((window) => Date.parse(window.resets_at) > now)
    .reduce<PlanWindow | undefined>(
      (tightest, window) =>
        tightest === undefined || window.used_percent > tightest.used_percent ? window : tightest,
      undefined
    );
}

export const CHAT_LIMIT_CLEAR = "clear" as const;

export type ChatLimitState =
  | { readonly kind: "clear" }
  | { readonly kind: "low"; readonly window: PlanWindow }
  | { readonly kind: "stopped"; readonly window: PlanWindow; readonly limit: number }
  | {
      readonly kind: "using_credits";
      readonly window: PlanWindow;
      readonly credits: PlanCredits;
      readonly limit: number | null;
    }
  | {
      readonly kind: "going_past";
      readonly window: PlanWindow;
      readonly limit: number;
      readonly until: string;
    }
  | { readonly kind: "used_up"; readonly window: PlanWindow };

const LOW_PERCENT = 80;

export function chatLimitState(
  plan: PlanLimits | undefined,
  settings: LimitSettings | null,
  now: number
): ChatLimitState {
  const window = tightestWindow(plan, now);
  if (window === undefined) return { kind: "clear" };
  const credits = plan?.credits ?? null;
  if (window.used_percent >= 100 && !hasPlanCredits(credits)) return { kind: "used_up", window };
  const limit = settings?.ardenLimitPercent ?? null;
  const until = settings?.keepGoingUntil ?? null;
  const keepGoing = until !== null && Date.parse(until) > now;
  if (
    window.used_percent >= 100 &&
    credits !== null &&
    settings !== null &&
    (limit === null || keepGoing)
  )
    return { kind: "using_credits", window, credits, limit };
  if (limit !== null && window.used_percent >= limit) {
    return keepGoing
      ? { kind: "going_past", window, limit, until }
      : { kind: "stopped", window, limit };
  }
  return window.used_percent >= LOW_PERCENT ? { kind: "low", window } : { kind: "clear" };
}

export function creditBalance(credits: PlanCredits): string {
  if (credits.kind === "unlimited") return "Unlimited";
  if (credits.balance === null) return credits.available ? "Available" : "Unavailable";
  if (credits.balance > 0 && credits.balance < 0.01) return "<0.01 credits";
  return `${credits.balance.toLocaleString(undefined, { maximumFractionDigits: 2 })} credits`;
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
  settings: LimitSettings | null,
  automationId: string,
  now: number
): string | undefined {
  if (plan === undefined || settings === null) return undefined;
  const background = effectiveBackgroundLimit(settings);
  const own = settings.automationLimits[automationId]?.pauseAtPercent ?? null;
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
