import { FocusChoiceSchema } from "@arden-hq/protocol/effect/sessions/focus-choices"
import {
  FOCUS_CHOICE_DECISION,
  FOCUS_CHOICE_STATUS,
  FOCUS_CHOICE_TARGET,
  type FocusChoice
} from "@arden-hq/protocol/sessions/focus-choices"
import { sha256Hex } from "@arden-hq/std/hash"
import { type Effect, Schema } from "effect"
import { namedPublicRef } from "../public-ref.js"
import type { ThreadRecord } from "./store.js"

const S = Schema
const NE = S.NonEmptyString
const NullStr = S.NullOr(S.String)
const NullId = S.NullOr(NE)
const Label = S.Trim.check(S.isMinLength(1), S.isMaxLength(160))
const NonNeg = S.Int.check(S.isGreaterThanOrEqualTo(0))

export const THREAD_LOCATION = { waiting: "waiting", source: "source", target: "target" } as const
export const THREAD_STEP = {
  applied: "applied",
  unchanged: "unchanged",
  refused: "refused"
} as const
export const RESOLVE_PRECHECK = { replay: "replay", conflict: "conflict", apply: "apply" } as const

type Loc = (typeof THREAD_LOCATION)[keyof typeof THREAD_LOCATION]
type Transition = "moved" | "kept" | "typed_here" | "brought_back"
type EventKind = "choose_target" | "choose_here" | "typed_here" | "bring_back"
export type ThreadEvent = { readonly kind: EventKind }
type ThreadStep =
  | {
      readonly kind: typeof THREAD_STEP.applied
      readonly location: Exclude<Loc, "waiting">
      readonly transition: Transition
      readonly effects: { readonly forwardToTarget: boolean; readonly answerSource: boolean }
    }
  | { readonly kind: typeof THREAD_STEP.unchanged }
  | { readonly kind: typeof THREAD_STEP.refused; readonly reason: string }

const applied = (
  location: Exclude<Loc, "waiting">,
  transition: Transition,
  forwardToTarget = false,
  answerSource = false
): ThreadStep => ({
  kind: "applied",
  location,
  transition,
  effects: { forwardToTarget, answerSource }
})
const refused = (reason: string): ThreadStep => ({ kind: "refused", reason })
const SAME: ThreadStep = { kind: "unchanged" }

const TRANSITIONS: Record<Loc, Record<EventKind, ThreadStep>> = {
  waiting: {
    choose_target: applied("target", "moved", true, false),
    choose_here: applied("source", "kept", false, true),
    typed_here: applied("source", "typed_here"),
    bring_back: refused("This thread has not moved; it is still here")
  },
  target: {
    choose_target: SAME,
    typed_here: SAME,
    choose_here: refused("This thread already moved to the other chat"),
    bring_back: applied("source", "brought_back")
  },
  source: {
    choose_here: SAME,
    typed_here: SAME,
    bring_back: SAME,
    choose_target: refused("This thread already continues here")
  }
}

const InternalFocusTargetSchema = S.Union([
  S.Struct({ kind: S.Literal("existing"), session_id: NE, session_ref: NE, label: Label }),
  S.Struct({
    kind: S.Literal("create"),
    name: Label,
    source_turn_id: NE,
    purpose: S.optionalKey(NE),
    starts_with: S.optionalKey(S.Array(S.String))
  })
])
export type InternalFocusTarget = typeof InternalFocusTargetSchema.Type

const CapturePolicySchema = S.Struct({
  origin: S.Literals(["chat", "automation", "task", "space", "unrecorded"] as const),
  task_item_id: NullId,
  task_generation: S.NullOr(NonNeg)
})
type CapturePolicy = typeof CapturePolicySchema.Type

const StoredFocusChoiceSchema = S.Struct({
  choice_id: NE,
  source_session_id: NE,
  space_id: NE,
  revision: NonNeg,
  target: InternalFocusTargetSchema,
  capture_policy: CapturePolicySchema,
  status: S.Literals([FOCUS_CHOICE_STATUS.offered, FOCUS_CHOICE_STATUS.settled]),
  decision: S.NullOr(
    S.Literals([FOCUS_CHOICE_DECISION.continueHere, FOCUS_CHOICE_DECISION.openTarget])
  ),
  result_session_id: NullId,
  target_session_id: NullId,
  settlement_client_id: NullStr,
  transition: S.NullOr(S.Literals(["moved", "kept", "typed_here", "brought_back"] as const)),
  transitioned_at: NullStr,
  created_at: S.String,
  updated_at: S.String,
  settled_at: NullStr
})
export type StoredFocusChoice = typeof StoredFocusChoiceSchema.Type

const threadName = (choice: StoredFocusChoice): string =>
  choice.target.kind === FOCUS_CHOICE_TARGET.existing ? choice.target.label : choice.target.name

export interface ThreadQueryRow {
  readonly question_id: string
  readonly focus_choice_json: string
  readonly source_ref: string
  readonly source_name: string | null
  readonly target_ref: string
  readonly target_name: string | null
}

type ResolvePrecheck =
  | { readonly kind: typeof RESOLVE_PRECHECK.replay }
  | { readonly kind: typeof RESOLVE_PRECHECK.conflict; readonly message: string }
  | { readonly kind: typeof RESOLVE_PRECHECK.apply; readonly event: ThreadEvent }

interface DeliveryBase<C> {
  readonly questionId: string
  readonly now: string
  readonly sessionId: string
  readonly context: C
  readonly runId: string
}

export const focusChoiceModel = {
  CapturePolicySchema,
  InternalFocusTargetSchema,
  StoredFocusChoiceSchema,
  nextThreadStep: (c: StoredFocusChoice, e: ThreadEvent): ThreadStep => {
    let loc: Loc = THREAD_LOCATION.source
    if (c.status === FOCUS_CHOICE_STATUS.offered) loc = THREAD_LOCATION.waiting
    else if (c.decision === FOCUS_CHOICE_DECISION.openTarget) loc = THREAD_LOCATION.target
    return TRANSITIONS[loc][e.kind]
  },
  sameFocusTarget: (
    t: InternalFocusTarget,
    req:
      | { readonly kind: "existing"; readonly session_ref: string }
      | { readonly kind: "create"; readonly name: string }
  ): boolean =>
    t.kind === FOCUS_CHOICE_TARGET.existing && req.kind === FOCUS_CHOICE_TARGET.existing
      ? t.session_ref === req.session_ref
      : t.kind === FOCUS_CHOICE_TARGET.create &&
        req.kind === FOCUS_CHOICE_TARGET.create &&
        t.name === req.name,
  initialStoredFocusChoice: (i: {
    readonly questionId: string
    readonly sourceSessionId: string
    readonly spaceId: string
    readonly target: InternalFocusTarget
    readonly capturePolicy: CapturePolicy
    readonly now: string
  }): StoredFocusChoice => ({
    choice_id: `focus-choice:${sha256Hex(i.questionId)}`,
    source_session_id: i.sourceSessionId,
    space_id: i.spaceId,
    revision: 0,
    target: i.target,
    capture_policy: i.capturePolicy,
    status: FOCUS_CHOICE_STATUS.offered,
    decision: null,
    result_session_id: null,
    target_session_id: null,
    settlement_client_id: null,
    transition: null,
    transitioned_at: null,
    created_at: i.now,
    updated_at: i.now,
    settled_at: null
  }),
  settleStoredFocusChoice: (i: {
    readonly choice: StoredFocusChoice
    readonly decision: (typeof FOCUS_CHOICE_DECISION)[keyof typeof FOCUS_CHOICE_DECISION]
    readonly owner: string
    readonly targetSessionId: string | null
    readonly clientId: string
    readonly transition: Transition
    readonly now: string
  }): StoredFocusChoice => ({
    ...i.choice,
    status: FOCUS_CHOICE_STATUS.settled,
    decision: i.decision,
    result_session_id: i.owner,
    target_session_id: i.targetSessionId,
    settlement_client_id: i.clientId,
    transition: i.transition,
    transitioned_at: i.now,
    revision: i.choice.revision + 1,
    updated_at: i.now,
    settled_at: i.choice.settled_at ?? i.now
  }),
  projectStoredFocusChoice: ({
    question_id,
    choice: c,
    result_session_ref
  }: {
    readonly question_id: string
    readonly choice: StoredFocusChoice
    readonly result_session_ref: string | null
  }): Effect.Effect<FocusChoice, Schema.SchemaError> =>
    S.decodeUnknownEffect(FocusChoiceSchema)({
      choice_id: c.choice_id,
      question_id,
      source_session_id: c.source_session_id,
      space_id: c.space_id,
      revision: c.revision,
      target:
        c.target.kind === FOCUS_CHOICE_TARGET.existing
          ? { kind: "existing" as const, session_ref: c.target.session_ref, label: c.target.label }
          : { kind: "create" as const, name: c.target.name },
      status: c.status,
      created_at: c.created_at,
      updated_at: c.updated_at,
      ...(c.status === FOCUS_CHOICE_STATUS.settled
        ? { decision: c.decision, result_session_ref, settled_at: c.settled_at }
        : {})
    }),
  threadRef: (questionId: string, choice: StoredFocusChoice): string =>
    namedPublicRef(threadName(choice), questionId),
  toThreadRecord: (
    i: Omit<ThreadQueryRow, "focus_choice_json"> & {
      readonly choice: StoredFocusChoice
      readonly sessionId: string
    }
  ): ThreadRecord => ({
    ref: namedPublicRef(threadName(i.choice), i.question_id),
    name: threadName(i.choice),
    side: i.choice.source_session_id === i.sessionId ? "source" : "target",
    location:
      i.choice.decision === FOCUS_CHOICE_DECISION.openTarget
        ? THREAD_LOCATION.target
        : THREAD_LOCATION.source,
    transition: i.choice.transition === "brought_back" ? "brought_back" : "moved",
    at: i.choice.transitioned_at ?? i.choice.updated_at,
    source: { ref: i.source_ref, name: i.source_name ?? "a chat" },
    target: { ref: i.target_ref, name: i.target_name ?? "a chat" }
  }),
  buildExistingTarget: (t: {
    readonly session_id: string
    readonly public_ref: string
    readonly name: string | null
  }): Extract<InternalFocusTarget, { readonly kind: "existing" }> => ({
    kind: "existing",
    session_id: t.session_id,
    session_ref: t.public_ref,
    label: t.name?.trim() || t.public_ref
  }),
  buildCreateTarget: (
    t: {
      readonly name: string
      readonly purpose?: string | undefined
      readonly starts_with?: ReadonlyArray<string> | undefined
    },
    source_turn_id: string
  ): Extract<InternalFocusTarget, { readonly kind: "create" }> => ({
    kind: "create",
    name: t.name,
    source_turn_id,
    ...(t.purpose === undefined ? {} : { purpose: t.purpose }),
    ...(t.starts_with === undefined ? {} : { starts_with: t.starts_with })
  }),
  precheckFocusResolve: (
    c: StoredFocusChoice,
    i: { readonly client_id: string; readonly decision: string; readonly expected_revision: number }
  ): ResolvePrecheck => {
    if (
      c.status === FOCUS_CHOICE_STATUS.settled &&
      c.settlement_client_id === i.client_id &&
      c.decision === i.decision
    )
      return { kind: RESOLVE_PRECHECK.replay }
    if (c.status === FOCUS_CHOICE_STATUS.offered && c.revision !== i.expected_revision)
      return {
        kind: RESOLVE_PRECHECK.conflict,
        message: "This Focus choice changed; review it again"
      }
    return {
      kind: RESOLVE_PRECHECK.apply,
      event: {
        kind: i.decision === FOCUS_CHOICE_DECISION.openTarget ? "choose_target" : "choose_here"
      }
    }
  },
  buildThreadMetadata: (
    src: { readonly session_id: string; readonly public_ref: string },
    t: Extract<InternalFocusTarget, { readonly kind: "create" }>
  ) => ({
    source_session_id: src.session_id,
    source_session_ref: src.public_ref,
    source_turn_id: t.source_turn_id,
    purpose: t.purpose ?? t.name,
    starts_with: t.starts_with ?? []
  }),
  buildThreadDelivery: <C>(
    i: DeliveryBase<C> & {
      readonly revision: number
      readonly body: string
      readonly sourceSessionId: string
      readonly messageId: string
    }
  ) => ({
    eventId: `thread:${i.questionId}:${i.revision}`,
    now: i.now,
    subject: "Thread moved here",
    body: i.body,
    payload: {
      kind: "thread" as const,
      sessionId: i.sessionId,
      context: i.context,
      runIds: [i.runId] as const,
      questionId: i.questionId,
      revision: i.revision,
      forwarded: { sessionId: i.sourceSessionId, messageId: i.messageId }
    }
  }),
  buildContinueHereDelivery: <C>(i: DeliveryBase<C>) => ({
    eventId: `question-answer:${i.questionId}`,
    now: i.now,
    subject: "Answer to your question",
    body: `<question_answer>${JSON.stringify({
      answer: "Continue here",
      instruction: "The user chose to continue this thread here. Continue it in this chat now."
    })}</question_answer>`,
    payload: {
      kind: "answer" as const,
      sessionId: i.sessionId,
      context: i.context,
      runIds: [i.runId] as const,
      questionId: i.questionId
    }
  })
} as const
