import { UPDATE_WEIGHT } from "@arden-hq/protocol/chat"
import {
  ENDING_DETAIL,
  ENDING_PURPOSE,
  ENDING_STATUS,
  PLACE_KIND,
  type EndingPurpose,
  type EndingRecord,
  type PlaceKind
} from "./ending.js"

export const EXECUTION_OUTCOME = {
  finished: "finished",
  blocked: "blocked",
  failed: "failed",
  cancelled: "cancelled",
  waiting: "waiting",
  silent: "silent"
} as const

export type ExecutionOutcome =
  | {
      readonly kind: typeof EXECUTION_OUTCOME.finished
      readonly detail: string | null
      readonly text: string
    }
  | {
      readonly kind: typeof EXECUTION_OUTCOME.blocked
      readonly detail: string | null
      readonly text: string
    }
  | {
      readonly kind: typeof EXECUTION_OUTCOME.failed
      readonly detail: string | null
      readonly text: string
    }
  | {
      readonly kind: typeof EXECUTION_OUTCOME.cancelled
      readonly detail: string | null
      readonly text: string
    }
  | {
      readonly kind: typeof EXECUTION_OUTCOME.waiting
      readonly detail: string | null
      readonly text: string
    }
  | {
      readonly kind: typeof EXECUTION_OUTCOME.silent
      readonly detail: string | null
      readonly text: string
    }

export const ATTENTION_VERDICT = {
  silent: "silent",
  digest: "digest",
  interrupt: "interrupt"
} as const

type AttentionUrgency = typeof UPDATE_WEIGHT.news | typeof UPDATE_WEIGHT.owed

export type AttentionVerdict =
  | { readonly kind: typeof ATTENTION_VERDICT.silent }
  | { readonly kind: typeof ATTENTION_VERDICT.digest }
  | { readonly kind: typeof ATTENTION_VERDICT.interrupt; readonly urgency: AttentionUrgency }

export interface EndingAttentionFacts {
  readonly purpose: EndingPurpose
  readonly placeKind: PlaceKind
  readonly recurring?: boolean
  readonly closedTask?: boolean
  readonly retryPending?: boolean
  readonly repeats?: boolean
  readonly news?: boolean
  readonly changed?: boolean
}

const ATTENTION_POLICY = {
  ending: "ending",
  storedEnding: "stored_ending"
} as const

export type AttentionPolicy =
  | ({ readonly kind: typeof ATTENTION_POLICY.ending } & EndingAttentionFacts)
  | {
      readonly kind: typeof ATTENTION_POLICY.storedEnding
      readonly purpose: EndingPurpose
      readonly placeKind: PlaceKind
      readonly shown: boolean
    }

export const executionOutcomeOf = (
  record: Pick<EndingRecord, "status" | "detail" | "text">
): ExecutionOutcome => {
  const { detail, text } = record
  switch (record.status) {
    case ENDING_STATUS.finished:
      return { kind: EXECUTION_OUTCOME.finished, detail, text }
    case ENDING_STATUS.blocked:
      return { kind: EXECUTION_OUTCOME.blocked, detail, text }
    case ENDING_STATUS.failed:
      return { kind: EXECUTION_OUTCOME.failed, detail, text }
    case ENDING_STATUS.cancelled:
      return { kind: EXECUTION_OUTCOME.cancelled, detail, text }
    case ENDING_STATUS.waiting:
      return { kind: EXECUTION_OUTCOME.waiting, detail, text }
    case ENDING_STATUS.silent:
      return { kind: EXECUTION_OUTCOME.silent, detail, text }
  }
}

const waitsOnOwner = (detail: string | null): boolean =>
  detail === ENDING_DETAIL.needsYou ||
  detail === ENDING_DETAIL.needsInput ||
  detail === ENDING_DETAIL.capability

const hasDeliverableOutcome = (outcome: ExecutionOutcome): boolean => {
  if (outcome.text.trim() === "") return false
  switch (outcome.kind) {
    case EXECUTION_OUTCOME.finished:
    case EXECUTION_OUTCOME.blocked:
    case EXECUTION_OUTCOME.failed:
      return true
    case EXECUTION_OUTCOME.cancelled:
    case EXECUTION_OUTCOME.waiting:
    case EXECUTION_OUTCOME.silent:
      return false
  }
}

const isDeliverableToChat = (
  outcome: ExecutionOutcome,
  purpose: EndingPurpose,
  placeKind: PlaceKind
): boolean =>
  placeKind === PLACE_KIND.chat &&
  purpose !== ENDING_PURPOSE.system &&
  hasDeliverableOutcome(outcome)

const isBackgroundDigestWithoutChat = (
  outcome: ExecutionOutcome,
  purpose: EndingPurpose,
  placeKind: PlaceKind
): boolean =>
  placeKind === PLACE_KIND.gone &&
  purpose !== ENDING_PURPOSE.system &&
  purpose !== ENDING_PURPOSE.chat &&
  hasDeliverableOutcome(outcome)

export const isEndingShown = (outcome: ExecutionOutcome, policy: EndingAttentionFacts): boolean => {
  if (!isDeliverableToChat(outcome, policy.purpose, policy.placeKind)) return false
  switch (policy.purpose) {
    case ENDING_PURPOSE.chat:
      return (
        outcome.kind === EXECUTION_OUTCOME.finished || outcome.kind === EXECUTION_OUTCOME.failed
      )
    case ENDING_PURPOSE.userAutomation:
      return (
        outcome.kind !== EXECUTION_OUTCOME.finished ||
        policy.repeats !== true ||
        policy.news === true ||
        policy.changed === true
      )
    case ENDING_PURPOSE.taskExecution:
      return (
        (outcome.kind === EXECUTION_OUTCOME.finished &&
          policy.closedTask === true &&
          policy.recurring !== true) ||
        (outcome.kind === EXECUTION_OUTCOME.failed && policy.retryPending !== true) ||
        (outcome.kind === EXECUTION_OUTCOME.blocked && waitsOnOwner(outcome.detail))
      )
    case ENDING_PURPOSE.system:
    case ENDING_PURPOSE.spaceReview:
      return false
  }
}

export const classifyAttention = (
  outcome: ExecutionOutcome,
  policy: AttentionPolicy
): AttentionVerdict => {
  if (isBackgroundDigestWithoutChat(outcome, policy.purpose, policy.placeKind))
    return { kind: ATTENTION_VERDICT.digest }
  if (!isDeliverableToChat(outcome, policy.purpose, policy.placeKind))
    return { kind: ATTENTION_VERDICT.silent }
  const shown =
    policy.kind === ATTENTION_POLICY.storedEnding ? policy.shown : isEndingShown(outcome, policy)
  if (!shown)
    return outcome.kind === EXECUTION_OUTCOME.finished && outcome.detail === ENDING_DETAIL.step
      ? { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.news }
      : { kind: ATTENTION_VERDICT.digest }
  return outcome.kind === EXECUTION_OUTCOME.failed ||
    (outcome.kind === EXECUTION_OUTCOME.blocked && waitsOnOwner(outcome.detail))
    ? { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.owed }
    : { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.news }
}
