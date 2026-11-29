import { UPDATE_WEIGHT } from "@arden-hq/protocol/chat"
import { Schema } from "effect"
import {
  ENDING_DETAIL,
  ENDING_PURPOSE,
  PLACE_KIND,
  type EndingPurpose,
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
export type ExecutionOutcomeKind = (typeof EXECUTION_OUTCOME)[keyof typeof EXECUTION_OUTCOME]
export const ExecutionOutcomeKindSchema = Schema.Literals(Object.values(EXECUTION_OUTCOME))
export type ExecutionOutcome = {
  [K in ExecutionOutcomeKind]: {
    readonly kind: K
    readonly detail: string | null
    readonly text: string
  }
}[ExecutionOutcomeKind]

export const ATTENTION_VERDICT = {
  silent: "silent",
  digest: "digest",
  interrupt: "interrupt"
} as const

export type AttentionVerdict =
  | { readonly kind: typeof ATTENTION_VERDICT.silent }
  | { readonly kind: typeof ATTENTION_VERDICT.digest }
  | {
      readonly kind: typeof ATTENTION_VERDICT.interrupt
      readonly urgency: typeof UPDATE_WEIGHT.news | typeof UPDATE_WEIGHT.owed
    }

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

export type AttentionPolicy =
  | ({ readonly kind: "ending" } & EndingAttentionFacts)
  | {
      readonly kind: "stored_ending"
      readonly purpose: EndingPurpose
      readonly placeKind: PlaceKind
      readonly shown: boolean
    }

const O = EXECUTION_OUTCOME
const waitsOnOwner = (d: string | null): boolean =>
  d === ENDING_DETAIL.needsYou || d === ENDING_DETAIL.needsInput || d === ENDING_DETAIL.capability
const deliverable = (o: ExecutionOutcome): boolean =>
  o.text.trim() !== "" && (o.kind === O.finished || o.kind === O.blocked || o.kind === O.failed)
const toChat = (o: ExecutionOutcome, purpose: EndingPurpose, placeKind: PlaceKind): boolean =>
  placeKind === PLACE_KIND.chat && purpose !== ENDING_PURPOSE.system && deliverable(o)

export const isEndingShown = (o: ExecutionOutcome, p: EndingAttentionFacts): boolean => {
  if (!toChat(o, p.purpose, p.placeKind)) return false
  switch (p.purpose) {
    case ENDING_PURPOSE.chat:
      return o.kind === O.finished || o.kind === O.failed
    case ENDING_PURPOSE.userAutomation:
      return o.kind !== O.finished || p.repeats !== true || p.news === true || p.changed === true
    case ENDING_PURPOSE.taskExecution:
      return (
        (o.kind === O.finished && p.closedTask === true && p.recurring !== true) ||
        (o.kind === O.failed && p.retryPending !== true) ||
        (o.kind === O.blocked && waitsOnOwner(o.detail))
      )
    case ENDING_PURPOSE.system:
      return false
  }
}

export const classifyAttention = (o: ExecutionOutcome, p: AttentionPolicy): AttentionVerdict => {
  if (
    p.placeKind === PLACE_KIND.gone &&
    p.purpose !== ENDING_PURPOSE.system &&
    p.purpose !== ENDING_PURPOSE.chat &&
    deliverable(o)
  )
    return { kind: ATTENTION_VERDICT.digest }
  if (!toChat(o, p.purpose, p.placeKind)) return { kind: ATTENTION_VERDICT.silent }
  const shown = p.kind === "stored_ending" ? p.shown : isEndingShown(o, p)
  if (!shown) {
    return o.kind === O.finished && o.detail === ENDING_DETAIL.step
      ? { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.news }
      : { kind: ATTENTION_VERDICT.digest }
  }
  return o.kind === O.failed || (o.kind === O.blocked && waitsOnOwner(o.detail))
    ? { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.owed }
    : { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.news }
}
