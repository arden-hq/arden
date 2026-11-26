import { FocusChoiceSchema } from "@arden-hq/protocol/effect/sessions/focus-choices"
import {
  FOCUS_CHOICE_DECISION,
  FOCUS_CHOICE_STATUS,
  FOCUS_CHOICE_TARGET,
  type FocusChoice
} from "@arden-hq/protocol/sessions/focus-choices"
import { sha256Hex } from "@arden-hq/std/hash"
import { type Effect, Schema } from "effect"
import type { ThreadRecord } from "./store.js"

export const THREAD_LOCATION = { waiting: "waiting", source: "source", target: "target" } as const

type ThreadLocation = {
  readonly kind: (typeof THREAD_LOCATION)[keyof typeof THREAD_LOCATION]
}

const THREAD_TRANSITION = {
  moved: "moved",
  kept: "kept",
  typedHere: "typed_here",
  broughtBack: "brought_back"
} as const

export const THREAD_STEP = {
  applied: "applied",
  unchanged: "unchanged",
  refused: "refused"
} as const

type ThreadTransition = (typeof THREAD_TRANSITION)[keyof typeof THREAD_TRANSITION]

const THREAD_EVENT = {
  chooseTarget: "choose_target",
  chooseHere: "choose_here",
  typedHere: "typed_here",
  bringBack: "bring_back"
} as const

export type ThreadEvent = { readonly kind: (typeof THREAD_EVENT)[keyof typeof THREAD_EVENT] }

interface ThreadEffects {
  readonly forwardToTarget: boolean
  readonly answerSource: boolean
}

type ThreadStep =
  | {
      readonly kind: typeof THREAD_STEP.applied
      readonly location: Exclude<ThreadLocation["kind"], "waiting">
      readonly transition: ThreadTransition
      readonly effects: ThreadEffects
    }
  | { readonly kind: typeof THREAD_STEP.unchanged }
  | { readonly kind: typeof THREAD_STEP.refused; readonly reason: string }

const none: ThreadEffects = { forwardToTarget: false, answerSource: false }

const threadStep = (location: ThreadLocation, event: ThreadEvent): ThreadStep => {
  switch (location.kind) {
    case THREAD_LOCATION.waiting:
      switch (event.kind) {
        case THREAD_EVENT.chooseTarget:
          return {
            kind: "applied",
            location: "target",
            transition: "moved",
            effects: { forwardToTarget: true, answerSource: false }
          }
        case THREAD_EVENT.chooseHere:
          return {
            kind: "applied",
            location: "source",
            transition: "kept",
            effects: { forwardToTarget: false, answerSource: true }
          }
        case THREAD_EVENT.typedHere:
          return { kind: "applied", location: "source", transition: "typed_here", effects: none }
        case THREAD_EVENT.bringBack:
          return { kind: "refused", reason: "This thread has not moved; it is still here" }
      }
      break
    case THREAD_LOCATION.target:
      switch (event.kind) {
        case THREAD_EVENT.chooseTarget:
        case THREAD_EVENT.typedHere:
          return { kind: "unchanged" }
        case THREAD_EVENT.chooseHere:
          return { kind: "refused", reason: "This thread already moved to the other chat" }
        case THREAD_EVENT.bringBack:
          return { kind: "applied", location: "source", transition: "brought_back", effects: none }
      }
      break
    case THREAD_LOCATION.source:
      switch (event.kind) {
        case THREAD_EVENT.chooseHere:
        case THREAD_EVENT.typedHere:
        case THREAD_EVENT.bringBack:
          return { kind: "unchanged" }
        case THREAD_EVENT.chooseTarget:
          return { kind: "refused", reason: "This thread already continues here" }
      }
  }
}

const InternalFocusTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("existing"),
    session_id: Schema.NonEmptyString,
    session_ref: Schema.NonEmptyString,
    label: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(160))
  }),
  Schema.Struct({
    kind: Schema.Literal("create"),
    name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
    source_turn_id: Schema.NonEmptyString,
    purpose: Schema.optionalKey(Schema.NonEmptyString),
    starts_with: Schema.optionalKey(Schema.Array(Schema.String))
  })
])
export type InternalFocusTarget = typeof InternalFocusTargetSchema.Type

const CapturePolicySchema = Schema.Struct({
  origin: Schema.Literals(["chat", "automation", "task", "space", "unrecorded"] as const),
  task_item_id: Schema.NullOr(Schema.NonEmptyString),
  task_generation: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
})
type CapturePolicy = typeof CapturePolicySchema.Type

const StoredFocusChoiceSchema = Schema.Struct({
  choice_id: Schema.NonEmptyString,
  source_session_id: Schema.NonEmptyString,
  space_id: Schema.NonEmptyString,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  target: InternalFocusTargetSchema,
  capture_policy: CapturePolicySchema,
  status: Schema.Literals([FOCUS_CHOICE_STATUS.offered, FOCUS_CHOICE_STATUS.settled]),
  decision: Schema.NullOr(
    Schema.Literals([FOCUS_CHOICE_DECISION.continueHere, FOCUS_CHOICE_DECISION.openTarget])
  ),
  result_session_id: Schema.NullOr(Schema.NonEmptyString),
  target_session_id: Schema.NullOr(Schema.NonEmptyString),
  settlement_client_id: Schema.NullOr(Schema.String),
  transition: Schema.NullOr(Schema.Literals(Object.values(THREAD_TRANSITION))),
  transitioned_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  settled_at: Schema.NullOr(Schema.String)
})
export type StoredFocusChoice = typeof StoredFocusChoiceSchema.Type

const nextThreadStep = (choice: StoredFocusChoice, event: ThreadEvent): ThreadStep =>
  threadStep(
    choice.status === FOCUS_CHOICE_STATUS.offered
      ? { kind: THREAD_LOCATION.waiting }
      : {
          kind:
            choice.decision === FOCUS_CHOICE_DECISION.openTarget
              ? THREAD_LOCATION.target
              : THREAD_LOCATION.source
        },
    event
  )

const sameFocusTarget = (
  target: InternalFocusTarget,
  requested:
    | { readonly kind: "existing"; readonly session_ref: string }
    | { readonly kind: "create"; readonly name: string }
): boolean =>
  target.kind === requested.kind &&
  (target.kind === FOCUS_CHOICE_TARGET.existing && requested.kind === FOCUS_CHOICE_TARGET.existing
    ? target.session_ref === requested.session_ref
    : target.kind === FOCUS_CHOICE_TARGET.create &&
      requested.kind === FOCUS_CHOICE_TARGET.create &&
      target.name === requested.name)

const initialStoredFocusChoice = (input: {
  readonly questionId: string
  readonly sourceSessionId: string
  readonly spaceId: string
  readonly target: InternalFocusTarget
  readonly capturePolicy: CapturePolicy
  readonly now: string
}): StoredFocusChoice => ({
  choice_id: `focus-choice:${sha256Hex(input.questionId)}`,
  source_session_id: input.sourceSessionId,
  space_id: input.spaceId,
  revision: 0,
  target: input.target,
  capture_policy: input.capturePolicy,
  status: FOCUS_CHOICE_STATUS.offered,
  decision: null,
  result_session_id: null,
  target_session_id: null,
  settlement_client_id: null,
  transition: null,
  transitioned_at: null,
  created_at: input.now,
  updated_at: input.now,
  settled_at: null
})

const settleStoredFocusChoice = (input: {
  readonly choice: StoredFocusChoice
  readonly decision: (typeof FOCUS_CHOICE_DECISION)[keyof typeof FOCUS_CHOICE_DECISION]
  readonly owner: string
  readonly targetSessionId: string | null
  readonly clientId: string
  readonly transition: ThreadTransition
  readonly now: string
}): StoredFocusChoice => ({
  ...input.choice,
  status: FOCUS_CHOICE_STATUS.settled,
  decision: input.decision,
  result_session_id: input.owner,
  target_session_id: input.targetSessionId,
  settlement_client_id: input.clientId,
  transition: input.transition,
  transitioned_at: input.now,
  revision: input.choice.revision + 1,
  updated_at: input.now,
  settled_at: input.choice.settled_at ?? input.now
})

const projectStoredFocusChoice = (input: {
  readonly question_id: string
  readonly choice: StoredFocusChoice
  readonly result_session_ref: string | null
}): Effect.Effect<FocusChoice, Schema.SchemaError> => {
  const { choice } = input
  const target =
    choice.target.kind === FOCUS_CHOICE_TARGET.existing
      ? {
          kind: "existing" as const,
          session_ref: choice.target.session_ref,
          label: choice.target.label
        }
      : { kind: "create" as const, name: choice.target.name }
  return Schema.decodeUnknownEffect(FocusChoiceSchema)({
    choice_id: choice.choice_id,
    question_id: input.question_id,
    source_session_id: choice.source_session_id,
    space_id: choice.space_id,
    revision: choice.revision,
    target,
    status: choice.status,
    created_at: choice.created_at,
    updated_at: choice.updated_at,
    ...(choice.status === FOCUS_CHOICE_STATUS.settled
      ? {
          decision: choice.decision,
          result_session_ref: input.result_session_ref,
          settled_at: choice.settled_at
        }
      : {})
  })
}

export interface ThreadQueryRow {
  readonly question_id: string
  readonly focus_choice_json: string
  readonly source_ref: string
  readonly source_name: string | null
  readonly target_ref: string
  readonly target_name: string | null
}

const toThreadRecord = (
  input: Omit<ThreadQueryRow, "focus_choice_json"> & {
    readonly choice: StoredFocusChoice
    readonly sessionId: string
  }
): ThreadRecord => ({
  threadId: input.question_id,
  name:
    input.choice.target.kind === FOCUS_CHOICE_TARGET.existing
      ? input.choice.target.label
      : input.choice.target.name,
  side: input.choice.source_session_id === input.sessionId ? "source" : "target",
  location:
    input.choice.decision === FOCUS_CHOICE_DECISION.openTarget
      ? THREAD_LOCATION.target
      : THREAD_LOCATION.source,
  transition: input.choice.transition === THREAD_TRANSITION.broughtBack ? "brought_back" : "moved",
  at: input.choice.transitioned_at ?? input.choice.updated_at,
  source: { ref: input.source_ref, name: input.source_name ?? "a chat" },
  target: { ref: input.target_ref, name: input.target_name ?? "a chat" }
})

const buildExistingTarget = (target: {
  readonly session_id: string
  readonly public_ref: string
  readonly name: string | null
}): Extract<InternalFocusTarget, { readonly kind: "existing" }> => ({
  kind: "existing",
  session_id: target.session_id,
  session_ref: target.public_ref,
  label: target.name?.trim() || target.public_ref
})

const buildCreateTarget = (
  target: {
    readonly name: string
    readonly purpose?: string | undefined
    readonly starts_with?: ReadonlyArray<string> | undefined
  },
  sourceTurnId: string
): Extract<InternalFocusTarget, { readonly kind: "create" }> => ({
  kind: "create",
  name: target.name,
  source_turn_id: sourceTurnId,
  ...(target.purpose === undefined ? {} : { purpose: target.purpose }),
  ...(target.starts_with === undefined ? {} : { starts_with: target.starts_with })
})

export const RESOLVE_PRECHECK = {
  replay: "replay",
  conflict: "conflict",
  apply: "apply"
} as const

type ResolvePrecheck =
  | { readonly kind: typeof RESOLVE_PRECHECK.replay }
  | { readonly kind: typeof RESOLVE_PRECHECK.conflict; readonly message: string }
  | { readonly kind: typeof RESOLVE_PRECHECK.apply; readonly event: ThreadEvent }

const precheckFocusResolve = (
  choice: StoredFocusChoice,
  input: {
    readonly client_id: string
    readonly decision: string
    readonly expected_revision: number
  }
): ResolvePrecheck => {
  if (
    choice.status === FOCUS_CHOICE_STATUS.settled &&
    choice.settlement_client_id === input.client_id &&
    choice.decision === input.decision
  )
    return { kind: RESOLVE_PRECHECK.replay }
  if (choice.status === FOCUS_CHOICE_STATUS.offered && choice.revision !== input.expected_revision)
    return {
      kind: RESOLVE_PRECHECK.conflict,
      message: "This Focus choice changed; review it again"
    }
  return {
    kind: RESOLVE_PRECHECK.apply,
    event: {
      kind:
        input.decision === FOCUS_CHOICE_DECISION.openTarget
          ? THREAD_EVENT.chooseTarget
          : THREAD_EVENT.chooseHere
    }
  }
}

const buildThreadMetadata = (
  source: { readonly session_id: string; readonly public_ref: string },
  target: Extract<InternalFocusTarget, { readonly kind: "create" }>
) => ({
  source_session_id: source.session_id,
  source_session_ref: source.public_ref,
  source_turn_id: target.source_turn_id,
  purpose: target.purpose ?? target.name,
  starts_with: target.starts_with ?? []
})

const buildThreadDelivery = <C>(input: {
  readonly questionId: string
  readonly revision: number
  readonly now: string
  readonly body: string
  readonly sessionId: string
  readonly context: C
  readonly runId: string
  readonly sourceSessionId: string
  readonly messageId: string
}) => ({
  eventId: `thread:${input.questionId}:${input.revision}`,
  now: input.now,
  subject: "Thread moved here",
  body: input.body,
  payload: {
    kind: "thread" as const,
    sessionId: input.sessionId,
    context: input.context,
    runIds: [input.runId] as const,
    questionId: input.questionId,
    revision: input.revision,
    forwarded: { sessionId: input.sourceSessionId, messageId: input.messageId }
  }
})

const buildContinueHereDelivery = <C>(input: {
  readonly questionId: string
  readonly now: string
  readonly sessionId: string
  readonly context: C
  readonly runId: string
}) => ({
  eventId: `question-answer:${input.questionId}`,
  now: input.now,
  subject: "Answer to your question",
  body: `<question_answer>${JSON.stringify({
    question_id: input.questionId,
    answer: "Continue here",
    instruction: "The user chose to continue this thread here. Continue it in this chat now."
  })}</question_answer>`,
  payload: {
    kind: "answer" as const,
    sessionId: input.sessionId,
    context: input.context,
    runIds: [input.runId] as const,
    questionId: input.questionId
  }
})

export const focusChoiceModel = {
  CapturePolicySchema,
  InternalFocusTargetSchema,
  StoredFocusChoiceSchema,
  buildContinueHereDelivery,
  buildCreateTarget,
  buildExistingTarget,
  buildThreadDelivery,
  buildThreadMetadata,
  initialStoredFocusChoice,
  nextThreadStep,
  precheckFocusResolve,
  projectStoredFocusChoice,
  sameFocusTarget,
  settleStoredFocusChoice,
  toThreadRecord
} as const
