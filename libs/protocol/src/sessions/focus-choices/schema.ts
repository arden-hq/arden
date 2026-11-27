import { cutText } from "@arden-hq/std/text"
import { Schema } from "effect"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../../common/schema.js"

export const FOCUS_CHOICE_TARGET = { existing: "existing", create: "create" } as const
export const FOCUS_CHOICE_STATUS = { offered: "offered", settled: "settled" } as const
export const FOCUS_CHOICE_DECISION = {
  continueHere: "continue_here",
  openTarget: "open_target"
} as const

const identity = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(1024))

const FocusChoiceTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(FOCUS_CHOICE_TARGET.existing),
    session_ref: identity,
    label: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(160))
  }),
  Schema.Struct({
    kind: Schema.Literal(FOCUS_CHOICE_TARGET.create),
    name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(160))
  })
])

const FocusChoiceDecisionSchema = Schema.Literals(Object.values(FOCUS_CHOICE_DECISION))
const FocusChoiceStatusSchema = Schema.Literals(Object.values(FOCUS_CHOICE_STATUS))

const focusChoiceFields = {
  choice_id: identity,
  question_id: identity,
  source_session_id: identity,
  space_id: identity,
  revision: NonNegativeIntSchema,
  target: FocusChoiceTargetSchema,
  created_at: IsoDateTimeStringSchema,
  updated_at: IsoDateTimeStringSchema
}

const OfferedFocusChoiceSchema = withExtras({
  ...focusChoiceFields,
  status: Schema.Literal(FOCUS_CHOICE_STATUS.offered)
})

const SettledFocusChoiceSchema = withExtras({
  ...focusChoiceFields,
  status: Schema.Literal(FOCUS_CHOICE_STATUS.settled),
  decision: FocusChoiceDecisionSchema,
  result_session_ref: identity,
  settled_at: IsoDateTimeStringSchema
})

export const FocusChoiceSchema = Schema.Union([OfferedFocusChoiceSchema, SettledFocusChoiceSchema])

export const ResolveFocusChoiceInputSchema = Schema.Struct({
  expected_revision: NonNegativeIntSchema,
  client_id: identity,
  decision: FocusChoiceDecisionSchema
})

export const ResolveFocusChoiceResponseSchema = withExtras({
  choice: SettledFocusChoiceSchema,
  session_ref: identity,
  created: Schema.Boolean
}).check(
  Schema.makeFilter((response) =>
    response.choice.result_session_ref === response.session_ref
      ? undefined
      : "Focus choice response must match its settled Session"
  )
)

export type FocusChoiceTarget = typeof FocusChoiceTargetSchema.Type
export type FocusChoiceStatus = typeof FocusChoiceStatusSchema.Type
export type FocusChoiceDecision = typeof FocusChoiceDecisionSchema.Type
export type OfferedFocusChoice = typeof OfferedFocusChoiceSchema.Type
export type SettledFocusChoice = typeof SettledFocusChoiceSchema.Type
export type FocusChoice = typeof FocusChoiceSchema.Type
export type ResolveFocusChoiceInput = typeof ResolveFocusChoiceInputSchema.Type
export type ResolveFocusChoiceResponse = typeof ResolveFocusChoiceResponseSchema.Type

const CHOICE_LABEL_MAX = 160

export function focusOpenLabel(target: FocusChoiceTarget): string {
  const label =
    target.kind === FOCUS_CHOICE_TARGET.existing
      ? `Continue in ${target.label}`
      : `Open a new chat: ${target.name}`
  return cutText(label, CHOICE_LABEL_MAX)
}
