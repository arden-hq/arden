import { Schema } from "effect"
import type { Agrees, Assert } from "../common/type-agreement.js"
import {
  ApprovalPresentationFieldSchema,
  type ApprovalPresentationField
} from "./approval-presentation.js"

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

export const APPROVAL_FILE_CHANGE_MODE = {
  created: "created",
  changed: "changed"
} as const

export type ApprovalFileChangeMode =
  (typeof APPROVAL_FILE_CHANGE_MODE)[keyof typeof APPROVAL_FILE_CHANGE_MODE]

export const APPROVAL_VAULT_KEY_MODE = {
  use: "use",
  ask: "ask"
} as const

export type ApprovalVaultKeyMode =
  (typeof APPROVAL_VAULT_KEY_MODE)[keyof typeof APPROVAL_VAULT_KEY_MODE]

export const MAIL_EDIT_FIELD = {
  subject: "subject",
  body: "body",
  omitAttachments: "omit_attachments"
} as const

export type MailEditField = (typeof MAIL_EDIT_FIELD)[keyof typeof MAIL_EDIT_FIELD]

export const MAIL_EDIT_BODY_KEY = {
  body: "body",
  note: "note"
} as const

export type MailEditBodyKey = (typeof MAIL_EDIT_BODY_KEY)[keyof typeof MAIL_EDIT_BODY_KEY]

export interface MailApprovalEdit {
  readonly account: string | null
  readonly fields: ReadonlyArray<MailEditField>
  readonly body_key: MailEditBodyKey
  readonly subject: string
  readonly body: string
  readonly omit_attachments: ReadonlyArray<number>
}

export type ApprovalCardDetail =
  | { readonly kind: typeof APPROVAL_CARD_DETAIL.none }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.command
      readonly cwd: string
      readonly access: string
      readonly command: string
      readonly running: string | null
      readonly warnings: ReadonlyArray<string>
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.fileChange
      readonly mode: typeof APPROVAL_FILE_CHANGE_MODE.created
      readonly name: string
      readonly directory: string
      readonly meta: string
      readonly content: string
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.fileChange
      readonly mode: typeof APPROVAL_FILE_CHANGE_MODE.changed
      readonly name: string
      readonly directory: string
      readonly meta: string
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.siteSecret
      readonly origin: string
      readonly host: string
      readonly name: string
      readonly purpose: string | null
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.vaultKey
      readonly mode: ApprovalVaultKeyMode
      readonly name: string
      readonly addresses: ReadonlyArray<string>
      readonly reason: string | null
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.vaultCardPay
      readonly card: string
      readonly card_id: string
      readonly shop: string
      readonly shop_host: string
      readonly tab_ref: string
      readonly amount: string
      readonly currency: string
      readonly reason: string | null
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.vaultCardFrame
      readonly card: string
      readonly card_id: string
      readonly shop: string
      readonly shop_host: string
      readonly tab_ref: string
      readonly frame: string
      readonly frame_host: string
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.mail
      readonly from: string
      readonly to: ReadonlyArray<string>
      readonly cc: ReadonlyArray<string>
      readonly subject: string
      readonly body: string
      readonly edit: MailApprovalEdit | null
    }
  | {
      readonly kind: typeof APPROVAL_CARD_DETAIL.calendar
      readonly account: string | null
      readonly heading: string
      readonly fields: ReadonlyArray<ApprovalPresentationField>
    }
  | { readonly kind: typeof APPROVAL_CARD_DETAIL.automation }

export interface ApprovalActionsDescriptor {
  readonly kind: ApprovalActionKind
  readonly headline: string
  readonly primary: ApprovalActionOption<typeof APPROVAL_ACTION_DECISION.approve>
  readonly reject: ApprovalActionOption<typeof APPROVAL_ACTION_DECISION.reject>
  readonly standing: ReadonlyArray<ApprovalActionOption<ApprovalStandingDecision>>
  readonly alternative: ApprovalAlternative
  readonly editable: boolean
  readonly allows_shortcut: boolean
  readonly detail: ApprovalCardDetail
}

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

export type ApprovalActionsDescriptorAgrees = Assert<
  Agrees<typeof ApprovalActionsDescriptorSchema.Type, ApprovalActionsDescriptor>
>
