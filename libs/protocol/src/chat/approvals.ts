import { Schema } from "effect"
import { ApprovalPresentationFieldSchema } from "./approval-presentation.js"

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

export const APPROVAL_ALTERNATIVE = { none: "none", offered: "offered" } as const

export const APPROVAL_CARD_DETAIL = {
  none: "none",
  command: "command",
  fileChange: "file_change",
  siteSecret: "site_secret",
  vaultKey: "vault_key",
  vaultCardPay: "vault_card_pay",
  vaultCardFrame: "vault_card_frame",
  mail: "mail",
  calendar: "calendar",
  automation: "automation"
} as const
export type ApprovalCardDetailKind =
  (typeof APPROVAL_CARD_DETAIL)[keyof typeof APPROVAL_CARD_DETAIL]

export const APPROVAL_FILE_CHANGE_MODE = { created: "created", changed: "changed" } as const
export type ApprovalFileChangeMode =
  (typeof APPROVAL_FILE_CHANGE_MODE)[keyof typeof APPROVAL_FILE_CHANGE_MODE]

export const APPROVAL_VAULT_KEY_MODE = { use: "use", ask: "ask" } as const
export type ApprovalVaultKeyMode =
  (typeof APPROVAL_VAULT_KEY_MODE)[keyof typeof APPROVAL_VAULT_KEY_MODE]

export const MAIL_EDIT_FIELD = {
  subject: "subject",
  body: "body",
  omitAttachments: "omit_attachments"
} as const
export type MailEditField = (typeof MAIL_EDIT_FIELD)[keyof typeof MAIL_EDIT_FIELD]

export const MAIL_EDIT_BODY_KEY = { body: "body", note: "note" } as const
export type MailEditBodyKey = (typeof MAIL_EDIT_BODY_KEY)[keyof typeof MAIL_EDIT_BODY_KEY]

const NullableStringSchema = Schema.Union([Schema.String, Schema.Null])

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

const MailApprovalEditSchema = Schema.Struct({
  account: NullableStringSchema,
  fields: Schema.Array(Schema.Literals(Object.values(MAIL_EDIT_FIELD))),
  body_key: Schema.Literals(Object.values(MAIL_EDIT_BODY_KEY)),
  subject: Schema.String,
  body: Schema.String,
  omit_attachments: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
})

const ApprovalCardDetailSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_CARD_DETAIL.none) }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.command),
    cwd: Schema.String,
    access: Schema.String,
    command: Schema.String,
    running: NullableStringSchema,
    warnings: Schema.Array(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.fileChange),
    mode: Schema.Literal(APPROVAL_FILE_CHANGE_MODE.created),
    name: Schema.String,
    directory: Schema.String,
    meta: Schema.String,
    content: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.fileChange),
    mode: Schema.Literal(APPROVAL_FILE_CHANGE_MODE.changed),
    name: Schema.String,
    directory: Schema.String,
    meta: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.siteSecret),
    origin: Schema.String,
    host: Schema.String,
    name: Schema.String,
    purpose: NullableStringSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.vaultKey),
    mode: Schema.Literals(Object.values(APPROVAL_VAULT_KEY_MODE)),
    name: Schema.String,
    addresses: Schema.Array(Schema.String),
    reason: NullableStringSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.vaultCardPay),
    card: Schema.String,
    card_id: Schema.String,
    shop: Schema.String,
    shop_host: Schema.String,
    tab_ref: Schema.String,
    amount: Schema.String,
    currency: Schema.String,
    reason: NullableStringSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.vaultCardFrame),
    card: Schema.String,
    card_id: Schema.String,
    shop: Schema.String,
    shop_host: Schema.String,
    tab_ref: Schema.String,
    frame: Schema.String,
    frame_host: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.mail),
    from: Schema.String,
    to: Schema.Array(Schema.String),
    cc: Schema.Array(Schema.String),
    subject: Schema.String,
    body: Schema.String,
    edit: Schema.Union([MailApprovalEditSchema, Schema.Null])
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD_DETAIL.calendar),
    account: NullableStringSchema,
    heading: Schema.String,
    fields: Schema.Array(ApprovalPresentationFieldSchema)
  }),
  Schema.Struct({ kind: Schema.Literal(APPROVAL_CARD_DETAIL.automation) })
])

export const ApprovalActionsDescriptorSchema = Schema.Struct({
  kind: Schema.Literals(Object.values(APPROVAL_ACTION_KIND)),
  headline: Schema.String,
  primary: ApprovalPrimaryOptionSchema,
  reject: ApprovalRejectOptionSchema,
  standing: Schema.Array(ApprovalStandingOptionSchema),
  alternative: ApprovalAlternativeSchema,
  editable: Schema.Boolean,
  allows_shortcut: Schema.Boolean,
  detail: ApprovalCardDetailSchema
})

export type ApprovalAlternative = typeof ApprovalAlternativeSchema.Type
export type MailApprovalEdit = typeof MailApprovalEditSchema.Type
export type ApprovalCardDetail = typeof ApprovalCardDetailSchema.Type
export type ApprovalActionsDescriptor = typeof ApprovalActionsDescriptorSchema.Type
