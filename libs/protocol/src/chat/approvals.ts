import { Schema } from "effect"
import type { Agrees, Assert } from "../common/type-agreement.js"

export const APPROVAL_ACTION_KIND = {
  permission: "permission",
  outcome: "outcome"
} as const

export type ApprovalActionKind = (typeof APPROVAL_ACTION_KIND)[keyof typeof APPROVAL_ACTION_KIND]

export const APPROVAL_ACTION_DECISION = {
  approve: "approve",
  reject: "reject",
  alwaysAllow: "always_allow",
  alwaysAllowEverywhere: "always_allow_everywhere",
  allowForSpace: "allow_for_space",
  saveDraft: "save_draft"
} as const

export type ApprovalActionDecision =
  (typeof APPROVAL_ACTION_DECISION)[keyof typeof APPROVAL_ACTION_DECISION]

export type ApprovalStandingDecision =
  | typeof APPROVAL_ACTION_DECISION.alwaysAllow
  | typeof APPROVAL_ACTION_DECISION.alwaysAllowEverywhere
  | typeof APPROVAL_ACTION_DECISION.allowForSpace

export interface ApprovalActionOption<
  Decision extends ApprovalActionDecision = ApprovalActionDecision
> {
  readonly label: string
  readonly decision: Decision
}

export const APPROVAL_ALTERNATIVE = {
  none: "none",
  offered: "offered"
} as const

export type ApprovalAlternative =
  | { readonly kind: typeof APPROVAL_ALTERNATIVE.none }
  | {
      readonly kind: typeof APPROVAL_ALTERNATIVE.offered
      readonly label: string
      readonly decision: typeof APPROVAL_ACTION_DECISION.saveDraft
    }

export interface ApprovalActionsDescriptor {
  readonly kind: ApprovalActionKind
  readonly headline: string
  readonly primary: ApprovalActionOption<typeof APPROVAL_ACTION_DECISION.approve>
  readonly reject: ApprovalActionOption<typeof APPROVAL_ACTION_DECISION.reject>
  readonly standing: ReadonlyArray<ApprovalActionOption<ApprovalStandingDecision>>
  readonly alternative: ApprovalAlternative
  readonly editable: boolean
}

const ApprovalPrimaryOptionSchema = Schema.Struct({
  label: Schema.String,
  decision: Schema.Literal(APPROVAL_ACTION_DECISION.approve)
})

const ApprovalRejectOptionSchema = Schema.Struct({
  label: Schema.String,
  decision: Schema.Literal(APPROVAL_ACTION_DECISION.reject)
})

const ApprovalStandingOptionSchema = Schema.Struct({
  label: Schema.String,
  decision: Schema.Literals([
    APPROVAL_ACTION_DECISION.alwaysAllow,
    APPROVAL_ACTION_DECISION.alwaysAllowEverywhere,
    APPROVAL_ACTION_DECISION.allowForSpace
  ] as const)
})

const ApprovalAlternativeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_ALTERNATIVE.none) }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_ALTERNATIVE.offered),
    label: Schema.String,
    decision: Schema.Literal(APPROVAL_ACTION_DECISION.saveDraft)
  })
])

export const ApprovalActionsDescriptorSchema = Schema.Struct({
  kind: Schema.Literals(Object.values(APPROVAL_ACTION_KIND)),
  headline: Schema.String,
  primary: ApprovalPrimaryOptionSchema,
  reject: ApprovalRejectOptionSchema,
  standing: Schema.Array(ApprovalStandingOptionSchema),
  alternative: ApprovalAlternativeSchema,
  editable: Schema.Boolean
})

export type ApprovalActionsDescriptorAgrees = Assert<
  Agrees<typeof ApprovalActionsDescriptorSchema.Type, ApprovalActionsDescriptor>
>
