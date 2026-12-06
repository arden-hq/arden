import type { ModelCapabilities } from "@arden-hq/loop"
import type { ModelDefinition } from "./host.js"

const THINKING_OFF = "none"
const EFFORT_ORDER: ReadonlyArray<string> = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]

export const OUTPUT_LIMIT_DELIVERY = { sent: "sent", omitted: "omitted" } as const

export const REASONING_ALLOWANCE_TOKENS = 4_096
export const COMPACTION_THINKING_ALLOWANCE_TOKENS = 32_768
export const COMPACTION_WINDOW_DIVISOR = 4
export const COMPACTION_COLD_EFFORT_CAP = "low"

export type OutputLimitDelivery = (typeof OUTPUT_LIMIT_DELIVERY)[keyof typeof OUTPUT_LIMIT_DELIVERY]

export const outputLimitDelivery = (capabilities: ModelCapabilities): OutputLimitDelivery =>
  capabilities.outputLimit ?? "sent"

export const sideCallEffort = ({
  assigned,
  declared,
  delivery
}: {
  readonly assigned: string | undefined
  readonly declared: ReadonlyArray<string>
  readonly delivery: OutputLimitDelivery
}): string | undefined =>
  assigned ??
  (delivery === OUTPUT_LIMIT_DELIVERY.sent && declared.includes(THINKING_OFF)
    ? THINKING_OFF
    : undefined)

export const capReasoningEffort = ({
  assigned,
  cap,
  declared
}: {
  readonly assigned: string | undefined
  readonly cap: string
  readonly declared: ReadonlyArray<string>
}): string | undefined => {
  if (declared.length === 0) return assigned
  const capIndex = EFFORT_ORDER.indexOf(cap)
  const assignedIndex = assigned === undefined ? -1 : EFFORT_ORDER.indexOf(assigned)
  if (assigned !== undefined && assignedIndex >= 0 && capIndex >= 0 && assignedIndex <= capIndex)
    return assigned
  if (declared.includes(cap)) return cap
  const lower = EFFORT_ORDER.slice(0, Math.max(0, capIndex)).findLast((effort) =>
    declared.includes(effort)
  )
  return (
    lower ?? EFFORT_ORDER.find((effort) => declared.includes(effort)) ?? declared[0] ?? assigned
  )
}

export const isLowerReasoningEffort = (
  candidate: string | undefined,
  baseline: string | undefined
): boolean => {
  if (candidate === undefined || candidate === baseline) return false
  const candidateIndex = EFFORT_ORDER.indexOf(candidate)
  if (candidateIndex < 0) return false
  if (baseline === undefined)
    return candidateIndex <= EFFORT_ORDER.indexOf(COMPACTION_COLD_EFFORT_CAP)
  const baselineIndex = EFFORT_ORDER.indexOf(baseline)
  return baselineIndex >= 0 && candidateIndex < baselineIndex
}

export const compactionOutputLimit = ({
  targetTokens,
  contextWindow,
  effort,
  outputCap,
  availableWindow
}: {
  readonly targetTokens: number
  readonly contextWindow: number
  readonly effort: string | undefined
  readonly outputCap: number | undefined
  readonly availableWindow?: number | undefined
}): number => {
  const windowQuarter = Math.max(1, Math.floor(contextWindow / COMPACTION_WINDOW_DIVISOR))
  const desired =
    effort === THINKING_OFF ? targetTokens * 2 : targetTokens + COMPACTION_THINKING_ALLOWANCE_TOKENS
  const bounded = Math.min(
    desired,
    windowQuarter,
    outputCap ?? Number.POSITIVE_INFINITY,
    availableWindow === undefined ? Number.POSITIVE_INFINITY : Math.max(1, availableWindow)
  )
  return Math.max(1, bounded)
}

export const compactionMinimumWarmOutput = ({
  targetTokens,
  contextWindow,
  effort,
  outputCap
}: {
  readonly targetTokens: number
  readonly contextWindow: number
  readonly effort: string | undefined
  readonly outputCap: number | undefined
}): number => {
  const fullReserve = compactionOutputLimit({ targetTokens, contextWindow, effort, outputCap })
  if (effort === THINKING_OFF) return Math.min(fullReserve, Math.max(1, targetTokens))
  return Math.min(fullReserve, Math.max(targetTokens, Math.floor(fullReserve / 2)))
}

export const sideCallOutputLimit = ({
  answerTokens,
  effort,
  outputCap
}: {
  readonly answerTokens: number
  readonly effort: string | undefined
  readonly outputCap: number | undefined
}): number =>
  Math.min(
    effort === THINKING_OFF ? answerTokens : answerTokens + REASONING_ALLOWANCE_TOKENS,
    outputCap ?? Number.POSITIVE_INFINITY
  )

export const chatStepOutputLimit = ({
  context,
  delivery
}: {
  readonly context: ModelDefinition["context"]
  readonly delivery: OutputLimitDelivery
}): number | undefined => {
  if (delivery === OUTPUT_LIMIT_DELIVERY.omitted) return undefined
  const room = context.hardLimit - context.compactionTrigger
  if (room < 1) return context.outputCap
  return Math.min(room, context.outputCap ?? Number.POSITIVE_INFINITY)
}
