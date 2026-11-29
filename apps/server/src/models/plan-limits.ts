import {
  effectiveBackgroundLimit,
  KEEP_GOING,
  PLAN_STOP,
  TOKEN_CAP,
  type LimitSettings,
  type PlanStop,
  type TokenCap
} from "@arden-hq/protocol/settings"
import { iso } from "../runtime/clock.js"
import {
  hasPlanCredits,
  type StoredPlanCredits as PlanCredits,
  type StoredPlanLimitsReport as PlanLimitsReport
} from "./plan-limits-shape.js"

export const stopPercent = (stop: PlanStop): number | undefined =>
  stop.kind === PLAN_STOP.at ? stop.percent : undefined

export const capTokens = (cap: TokenCap): number | undefined =>
  cap.kind === TOKEN_CAP.capped ? cap.tokens : undefined

export const keepGoingUntil = (settings: LimitSettings): number | undefined =>
  settings.keepGoing.kind === KEEP_GOING.until ? Date.parse(settings.keepGoing.until) : undefined

export interface PlanWindowReading {
  readonly usedPercent: number
  readonly windowSeconds: number
  readonly resetsAt: number
}

export interface PlanReading {
  readonly provider: string
  readonly plan: string | undefined
  readonly windows: ReadonlyArray<PlanWindowReading>
  readonly credits: PlanCredits | undefined
  readonly observedAt: number
}

export interface PlanLimitsSource {
  readonly latest: () => PlanReading | undefined
  readonly history: () => ReadonlyArray<PlanReading>
  readonly refresh: (signal: AbortSignal) => Promise<PlanReading | undefined>
  readonly onReading: (listener: () => void) => () => void
}

export const nextPlanReset = (reading: PlanReading | undefined, now: number): number | undefined =>
  reading?.windows.reduce<number | undefined>((soonest, window) => {
    if (window.resetsAt <= now) return soonest
    return soonest === undefined ? window.resetsAt : Math.min(soonest, window.resetsAt)
  }, undefined)

const STALE_MS = 60_000
const REFRESH_TIMEOUT_MS = 5_000
const HOUR = 3_600_000

export const currentPlanReading = async (
  source: PlanLimitsSource,
  now: number
): Promise<PlanReading | undefined> => {
  const latest = source.latest()
  if (latest !== undefined && now - latest.observedAt < STALE_MS) return latest
  try {
    return (await source.refresh(AbortSignal.timeout(REFRESH_TIMEOUT_MS))) ?? latest
  } catch {
    return latest
  }
}

export const QUOTA_CLASS = { interactive: "interactive", background: "background" } as const
export type QuotaClass = (typeof QUOTA_CLASS)[keyof typeof QUOTA_CLASS]

const QUOTA_PAUSE_REASON = {
  planUsedUp: "plan_used_up",
  ardenLimit: "arden_limit",
  backgroundLimit: "background_limit",
  itemLimit: "item_limit"
} as const
export type QuotaPauseReason = (typeof QUOTA_PAUSE_REASON)[keyof typeof QUOTA_PAUSE_REASON]

export const QUOTA_DECISION = { admit: "admit", pause: "pause" } as const
export type QuotaDecision =
  | { readonly kind: typeof QUOTA_DECISION.admit }
  | {
      readonly kind: typeof QUOTA_DECISION.pause
      readonly reason: QuotaPauseReason
      readonly until: number
    }

export interface QuotaLimits {
  readonly ardenLimitPercent: number | undefined
  readonly backgroundLimitPercent: number | undefined
  readonly keepGoingUntil: number | undefined
}

export const quotaDecision = ({
  reading,
  limits,
  quotaClass,
  itemLimitPercent,
  now
}: {
  readonly reading: PlanReading | undefined
  readonly limits: QuotaLimits
  readonly quotaClass: QuotaClass
  readonly itemLimitPercent: number | undefined
  readonly now: number
}): QuotaDecision => {
  if (reading === undefined) return { kind: QUOTA_DECISION.admit }
  const keepGoing = limits.keepGoingUntil !== undefined && limits.keepGoingUntil > now
  const { percent, reason } =
    quotaClass === QUOTA_CLASS.interactive
      ? {
          percent: keepGoing ? undefined : limits.ardenLimitPercent,
          reason: "arden_limit" as const
        }
      : [
          { percent: limits.ardenLimitPercent, reason: "arden_limit" as const },
          { percent: limits.backgroundLimitPercent, reason: "background_limit" as const },
          { percent: itemLimitPercent, reason: "item_limit" as const }
        ].reduce((lowest, candidate) =>
          candidate.percent !== undefined &&
          (lowest.percent === undefined || candidate.percent < lowest.percent)
            ? candidate
            : lowest
        )
  const blocking = reading.windows.flatMap(
    (window): ReadonlyArray<{ readonly reason: QuotaPauseReason; readonly until: number }> => {
      if (window.resetsAt <= now) return []
      if (window.usedPercent >= 100 && !hasPlanCredits(reading.credits))
        return [{ reason: "plan_used_up", until: window.resetsAt }]
      return percent !== undefined && window.usedPercent >= percent
        ? [{ reason, until: window.resetsAt }]
        : []
    }
  )
  if (blocking.length === 0) return { kind: QUOTA_DECISION.admit }
  const last = blocking.reduce((a, b) => (b.until > a.until ? b : a))
  const usedUp = blocking.some((block) => block.reason === QUOTA_PAUSE_REASON.planUsedUp)
  return {
    kind: QUOTA_DECISION.pause,
    reason: usedUp ? "plan_used_up" : last.reason,
    until: last.until
  }
}

export const quotaLimits = (settings: LimitSettings): QuotaLimits => ({
  ardenLimitPercent: stopPercent(settings.ardenLimit),
  backgroundLimitPercent: stopPercent(settings.backgroundLimit),
  keepGoingUntil: keepGoingUntil(settings)
})

export const automationLimitPercent = (
  settings: LimitSettings,
  automationId: string | undefined
): number | undefined => {
  const limit = automationId === undefined ? undefined : settings.automationLimits[automationId]
  return limit === undefined ? undefined : stopPercent(limit.pause)
}

export const automationTokenCap = (
  settings: LimitSettings,
  automationId: string
): number | undefined => {
  const limit = settings.automationLimits[automationId]
  return limit === undefined ? undefined : capTokens(limit.cap)
}

const recentRate = (
  window: PlanWindowReading,
  history: ReadonlyArray<{ readonly at: number; readonly usedPercent: number }>,
  elapsedMs: number,
  now: number
): number => {
  const span = window.windowSeconds <= 5 * 3600 ? HOUR : 24 * HOUR
  const first = history.find((point) => point.at >= now - span)
  if (first !== undefined && now > first.at) {
    const rise = window.usedPercent - first.usedPercent
    if (rise >= 3 || now - first.at >= span / 8) return rise / (now - first.at)
  }
  return elapsedMs > 0 ? window.usedPercent / elapsedMs : 0
}

export const planLimitsReport = (
  reading: PlanReading | undefined,
  history: ReadonlyArray<PlanReading>,
  limitPercent: number,
  now: number
): PlanLimitsReport => ({
  plans:
    reading === undefined
      ? []
      : [
          {
            provider: reading.provider,
            plan: reading.plan ?? null,
            credits: reading.credits ?? null,
            windows: reading.windows.map((window) => {
              const points = history.flatMap((item) =>
                item.windows
                  .filter(
                    (earlier) =>
                      earlier.windowSeconds === window.windowSeconds &&
                      Math.abs(earlier.resetsAt - window.resetsAt) < HOUR
                  )
                  .map((earlier) => ({ at: item.observedAt, usedPercent: earlier.usedPercent }))
              )
              const length = window.windowSeconds * 1000
              const elapsedShare = Math.min(1, Math.max(0, 1 - (window.resetsAt - now) / length))
              const pacePercent = limitPercent * elapsedShare
              const perMs = recentRate(window, points, elapsedShare * length, now)
              const left = limitPercent - window.usedPercent
              const reachesAt = perMs > 0 && left > 0 ? now + left / perMs : undefined
              return {
                used_percent: window.usedPercent,
                window_seconds: window.windowSeconds,
                resets_at: iso(window.resetsAt),
                pace: {
                  limit_percent: limitPercent,
                  elapsed_percent: Math.round(elapsedShare * 1000) / 10,
                  on_pace_percent: Math.round(pacePercent * 10) / 10,
                  ahead: elapsedShare >= 0.1 && window.usedPercent > pacePercent + 5,
                  reaches_limit_at:
                    reachesAt !== undefined && reachesAt < window.resetsAt ? iso(reachesAt) : null
                }
              }
            }),
            observed_at: iso(reading.observedAt)
          }
        ]
})

export interface PlanLimitNotice {
  readonly level: "background" | "arden" | "used_up"
  readonly usedPercent: number
  readonly limitPercent: number | null
  readonly windowSeconds: number
  readonly resetsAt: string
}

export const planLimitNotice = (
  reading: PlanReading | undefined,
  settings: LimitSettings,
  now: number
): PlanLimitNotice | undefined => {
  const window = reading?.windows
    .filter((candidate) => candidate.resetsAt > now)
    .reduce<PlanWindowReading | undefined>(
      (fullest, candidate) =>
        fullest === undefined || candidate.usedPercent > fullest.usedPercent ? candidate : fullest,
      undefined
    )
  if (window === undefined) return undefined
  const arden = stopPercent(settings.ardenLimit) ?? null
  const background = stopPercent(effectiveBackgroundLimit(settings)) ?? null
  const base = {
    usedPercent: window.usedPercent,
    windowSeconds: window.windowSeconds,
    resetsAt: iso(window.resetsAt)
  }
  if (window.usedPercent >= 100 && !hasPlanCredits(reading?.credits))
    return { ...base, level: "used_up", limitPercent: null }
  const until = keepGoingUntil(settings)
  if (arden !== null && window.usedPercent >= arden && !(until !== undefined && until > now))
    return { ...base, level: "arden", limitPercent: arden }
  if (background !== null && window.usedPercent >= background)
    return { ...base, level: "background", limitPercent: background }
  return undefined
}
