import { IsoDateTimeStringSchema, NonNegativeIntSchema } from "@arden-hq/protocol/effect/common"
import { AnswerWithdrawalReasonSchema, RuleSavedInSchema } from "@arden-hq/protocol/effect/runs"
import {
  OFFER_SAVED,
  OFFER_TOOL,
  QUESTION_PART,
  QUESTION_RESOLUTION,
  QUESTION_TEXT,
  QUESTION_TIMER_FALLBACK,
  RUN_QUESTION_ANSWER,
  RUN_QUESTION_CONTINUATION,
  RUN_QUESTION_STATUS,
  answerSaid,
  answerWords,
  type AnswerSaid,
  type QuestionText,
  type ResolveRunQuestionInput,
  type RunQuestion,
  type RunQuestionAnswerValue,
  type RunQuestionList
} from "@arden-hq/protocol/runs"
import { Schema } from "effect"
import { RunContextSchema, wireRunContext } from "./stored-context.js"

const S = Schema
const Opt = S.optionalKey
const Null = S.NullOr
const Lit = S.Literal
const Ts = IsoDateTimeStringSchema
const trim = (max: number) => S.Trim.check(S.isMinLength(1), S.isMaxLength(max))
const id = trim(1024)
const txt = trim(8000)

const uniqueIds = (ids: ReadonlyArray<string>): string | undefined =>
  new Set(ids).size === ids.length ? undefined : "choice ids must be unique"

export const StoredRunQuestionContentSchema = S.Struct({
  prompt: txt.pipe(
    S.annotateEncoded({ description: "One specific question that needs the user's decision." })
  ),
  detail: Null(txt).annotate({
    description: "Relevant draft or context, or null if the question is self-contained."
  }),
  choices: S.Array(
    S.Struct({
      id: id.pipe(S.annotateEncoded({ description: "Stable choice identifier." })),
      label: trim(160).pipe(
        S.annotateEncoded({ description: "Short label shown on the answer button." })
      ),
      detail: Opt(
        trim(240).pipe(
          S.annotateEncoded({
            description: "One plain line under the label saying what this choice means."
          })
        )
      )
    })
  )
    .check(
      S.isMaxLength(6),
      S.makeFilter((cs) => uniqueIds(cs.map((c) => c.id)))
    )
    .pipe(
      S.annotateEncoded({
        description: "Up to six choices; use an empty array for a free-text answer."
      })
    ),
  multiple: Opt(
    S.Boolean.annotate({ description: "True when the user may pick more than one choice." })
  )
})

const StoredRunQuestionAnswerSchema = S.Union([
  S.Struct({ kind: Lit("text"), text: txt }),
  S.Struct({ kind: Lit("choice"), choice_id: id }),
  S.Struct({
    kind: Lit("choices"),
    choice_ids: S.Array(id).check(S.isMinLength(1), S.isMaxLength(6), S.makeFilter(uniqueIds)),
    text: Opt(txt)
  }),
  S.Struct({ kind: Lit("hold") }),
  S.Struct({ kind: Lit("cancel") }),
  S.Struct({ kind: Lit("dismiss") })
])

export const StoredRunQuestionSchema = S.Struct({
  question_id: id,
  run_id: id,
  turn_id: id,
  session_id: id,
  destination_session_id: id,
  context: RunContextSchema,
  content: StoredRunQuestionContentSchema,
  status: S.Literals(["open", "suspended", "closed", "resolved"]),
  resolution: Null(
    S.Struct({ client_id: id, answer: StoredRunQuestionAnswerSchema, resolved_at: Ts })
  ),
  continuation: Null(
    S.Union([
      S.Struct({ kind: Lit("queued") }),
      S.Struct({ kind: Lit("steering"), run_id: id }),
      S.Struct({ kind: Lit("steered"), run_id: id, at: Ts }),
      S.Struct({ kind: Lit("started"), run_id: id, at: Ts }),
      S.Struct({ kind: Lit("withdrawn"), reason: AnswerWithdrawalReasonSchema, at: Ts })
    ])
  ),
  focus_choice: Null(
    S.Struct({
      space_id: id,
      revision: NonNegativeIntSchema,
      status: S.Literals(["offered", "settled"] as const)
    })
  ),
  permission_offer: Null(S.Struct({ tool_name: Null(id), saved_in: Null(RuleSavedInSchema) })),
  contract_proposal: Opt(
    S.Struct({
      item_id: id,
      task: S.String,
      change: S.Literals(["add", "replace", "remove"]),
      line: S.String
    })
  ),
  source_title: Opt(S.String),
  continuity_revision: Null(NonNegativeIntSchema),
  created_at: Ts,
  timer: Opt(
    S.Struct({
      expires_at: Ts,
      seconds: S.Int.check(S.isGreaterThan(0)),
      fallback_choice_id: Null(id),
      status: S.Literals(["pending", "elapsed", "cancelled"])
    })
  )
}).check(
  S.makeFilter((q) => {
    if (q.timer === undefined) return undefined
    if (q.focus_choice !== null || q.permission_offer !== null || q.contract_proposal !== undefined)
      return "timers require an ordinary question"
    if (q.timer.fallback_choice_id === null) return undefined
    return q.content.choices[0]?.id === q.timer.fallback_choice_id && q.content.multiple !== true
      ? undefined
      : "timers require an ordinary single-choice question and its first choice as fallback"
  }),
  S.makeFilter((q) =>
    (q.status === RUN_QUESTION_STATUS.resolved) === (q.resolution !== null)
      ? undefined
      : "resolved questions must have exactly one resolution"
  )
)

export type StoredRunQuestion = typeof StoredRunQuestionSchema.Type
export type StoredRunQuestionAnswer = typeof StoredRunQuestionAnswerSchema.Type
export type StoredRunQuestionContent = typeof StoredRunQuestionContentSchema.Type

export const StoredResolveInputSchema = S.Struct({
  client_id: id,
  answer: S.Union([
    StoredRunQuestionAnswerSchema,
    S.Struct({ kind: Lit(RUN_QUESTION_ANSWER.wait) })
  ])
})
export type StoredResolveAnswer =
  | StoredRunQuestionAnswer
  | { readonly kind: typeof RUN_QUESTION_ANSWER.wait }
export interface StoredRunQuestionList {
  readonly questions: ReadonlyArray<StoredRunQuestion>
  readonly next: RunQuestionList["next"]
}
export interface StoredResolveInput {
  readonly client_id: string
  readonly answer: StoredResolveAnswer
}

const given = (v: string | null | undefined): QuestionText =>
  v == null ? { kind: QUESTION_TEXT.none } : { kind: QUESTION_TEXT.given, text: v }
const part = <T extends object>(v: T | null | undefined) =>
  v == null ? { kind: QUESTION_PART.none } : { kind: QUESTION_PART.present, ...v }
const wireAnswer = (a: StoredRunQuestionAnswer): RunQuestionAnswerValue =>
  a.kind !== RUN_QUESTION_ANSWER.choices
    ? a
    : { kind: a.kind, choice_ids: a.choice_ids, typed: given(a.text) }

export const storedResolveAnswer = (a: ResolveRunQuestionInput["answer"]): StoredResolveAnswer =>
  a.kind !== RUN_QUESTION_ANSWER.choices
    ? a
    : {
        kind: a.kind,
        choice_ids: a.choice_ids,
        ...(a.typed.kind === QUESTION_TEXT.none ? {} : { text: a.typed.text })
      }

export const storedResolveInput = (i: ResolveRunQuestionInput): StoredResolveInput => ({
  client_id: i.client_id,
  answer: storedResolveAnswer(i.answer)
})

export const wireRunQuestion = (q: StoredRunQuestion): RunQuestion => ({
  question_id: q.question_id,
  run_id: q.run_id,
  turn_id: q.turn_id,
  session_id: q.session_id,
  destination_session_id: q.destination_session_id,
  context: wireRunContext(q.context),
  content: {
    prompt: q.content.prompt,
    detail: given(q.content.detail),
    choices: q.content.choices.map((c) => ({ id: c.id, label: c.label, detail: given(c.detail) })),
    multiple: q.content.multiple === true
  },
  status: q.status,
  resolution:
    q.resolution === null
      ? { kind: QUESTION_RESOLUTION.unresolved }
      : {
          kind: QUESTION_RESOLUTION.resolved,
          client_id: q.resolution.client_id,
          answer: wireAnswer(q.resolution.answer),
          resolved_at: q.resolution.resolved_at
        },
  continuation: q.continuation ?? { kind: RUN_QUESTION_CONTINUATION.none },
  focus_choice: part(q.focus_choice),
  permission_offer: part(
    q.permission_offer === null
      ? null
      : {
          tool:
            q.permission_offer.tool_name === null
              ? { kind: OFFER_TOOL.other }
              : { kind: OFFER_TOOL.tool, tool_name: q.permission_offer.tool_name },
          saved:
            q.permission_offer.saved_in === null
              ? { kind: OFFER_SAVED.unsaved }
              : { kind: OFFER_SAVED.saved, place: q.permission_offer.saved_in }
        }
  ),
  contract_proposal: part(q.contract_proposal),
  source_title: part(q.source_title === undefined ? undefined : { title: q.source_title }),
  continuity: part(q.continuity_revision === null ? null : { revision: q.continuity_revision }),
  created_at: q.created_at,
  timer: part(
    q.timer === undefined
      ? undefined
      : {
          expires_at: q.timer.expires_at,
          seconds: q.timer.seconds,
          fallback:
            q.timer.fallback_choice_id === null
              ? { kind: QUESTION_TIMER_FALLBACK.continue }
              : { kind: QUESTION_TIMER_FALLBACK.choice, choice_id: q.timer.fallback_choice_id },
          status: q.timer.status
        }
  )
})

export const wireRunQuestionList = (list: StoredRunQuestionList): RunQuestionList => ({
  questions: list.questions.map(wireRunQuestion),
  next: list.next
})

export const storedAnswerSaid = (
  choices: ReadonlyArray<{ readonly id: string; readonly label: string }>,
  answer: StoredRunQuestionAnswer
): AnswerSaid | undefined => answerSaid(choices, wireAnswer(answer))

export const storedAnswerWords = (
  choices: ReadonlyArray<{ readonly id: string; readonly label: string }>,
  answer: StoredRunQuestionAnswer
): string | undefined => {
  const said = storedAnswerSaid(choices, answer)
  return said === undefined ? undefined : answerWords(said)
}
