import { Schema } from "effect"
import { GoogleGrantSchema } from "../google/schema.js"

export const PREVIOUS_VALUE = { none: "none", previous: "previous" } as const
export const EDITABLE_KIND = {
  fixed: "fixed",
  arguments: "arguments",
  mailDraft: "mail_draft"
} as const
export const IMAGE_RING = { unmarked: "unmarked", marked: "marked" } as const
export const PRESENTATION_IMAGE = { none: "none", image: "image" } as const
export const NEEDS_GRANT = { none: "none", needed: "needed" } as const
export const PRESENTATION_BODY = { none: "none", body: "body" } as const
export const COMMAND_BODY_LABEL = "Command"
export const PRESENTATION_TEXT = { none: "none", text: "text" } as const
export const APPROVAL_ATTACHMENT = { file: "file", link: "link" } as const

export const APPROVAL_FIELD_LABEL = Object.freeze({
  site: "Site",
  secret: "Secret",
  key: "Key",
  sendTo: "Send only to",
  reason: "For",
  card: "Card",
  cardId: "Card id",
  amount: "Amount",
  shop: "Shop",
  tab: "Tab",
  frame: "Frame"
})

export const APPROVAL_PRESENTATION_LIMITS = Object.freeze({
  title: 160,
  subject: 512,
  decisionLabel: 32,
  note: 240,
  why: 240,
  grantRule: 512,
  fields: 16,
  editableFields: 16,
  editableArguments: 200_000,
  fieldLabel: 64,
  fieldValue: 4_096,
  bodyLabel: 64,
  bodyText: 500_000,
  imageSrc: 200_000,
  imageSide: 4_096
})

const INLINE_IMAGE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/u

export const INLINE_IMAGE_PATTERN = INLINE_IMAGE

const EditableArgumentsSchema = Schema.Record(Schema.String, Schema.Json)

const boundedText = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))

const imageSide = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: APPROVAL_PRESENTATION_LIMITS.imageSide })
)
const fraction = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

const editableFields = {
  fields: Schema.Array(boundedText(APPROVAL_PRESENTATION_LIMITS.fieldLabel)).check(
    Schema.isMaxLength(APPROVAL_PRESENTATION_LIMITS.editableFields)
  ),
  arguments: EditableArgumentsSchema
}

const presentationText = (maximum: number) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(PRESENTATION_TEXT.none) }),
    Schema.Struct({ kind: Schema.Literal(PRESENTATION_TEXT.text), text: boundedText(maximum) })
  ])

const previousValue = (maximum: number) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(PREVIOUS_VALUE.none) }),
    Schema.Struct({ kind: Schema.Literal(PREVIOUS_VALUE.previous), text: boundedText(maximum) })
  ])

export const ApprovalAttachmentSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_ATTACHMENT.file),
    index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 499 })),
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
    media_type: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_ATTACHMENT.link),
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
    media_type: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    url: Schema.String.check(Schema.isMaxLength(8192))
  })
])

export const ApprovalPresentationFieldSchema = Schema.Struct({
  label: boundedText(APPROVAL_PRESENTATION_LIMITS.fieldLabel),
  value: boundedText(APPROVAL_PRESENTATION_LIMITS.fieldValue),
  from: previousValue(APPROVAL_PRESENTATION_LIMITS.fieldValue)
})

const BodyFields = {
  label: boundedText(APPROVAL_PRESENTATION_LIMITS.bodyLabel),
  text: boundedText(APPROVAL_PRESENTATION_LIMITS.bodyText),
  before: previousValue(APPROVAL_PRESENTATION_LIMITS.bodyText)
}

const PresentationBodySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PRESENTATION_BODY.none) }),
  Schema.Struct({ kind: Schema.Literal(PRESENTATION_BODY.body), ...BodyFields })
])

const GrantFields = {
  grant: GoogleGrantSchema,
  account: boundedText(APPROVAL_PRESENTATION_LIMITS.fieldValue)
}

const NeedsGrantSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(NEEDS_GRANT.none) }),
  Schema.Struct({ kind: Schema.Literal(NEEDS_GRANT.needed), ...GrantFields })
])

const ApprovalPresentationEditableSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(EDITABLE_KIND.arguments), ...editableFields }),
  Schema.Struct({
    kind: Schema.Literal(EDITABLE_KIND.mailDraft),
    ...editableFields,
    account: boundedText(APPROVAL_PRESENTATION_LIMITS.fieldValue)
  })
])

const ApprovalEditableSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(EDITABLE_KIND.fixed) }),
  ApprovalPresentationEditableSchema
])

const ImageRingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(IMAGE_RING.unmarked) }),
  Schema.Struct({
    kind: Schema.Literal(IMAGE_RING.marked),
    x: fraction,
    y: fraction,
    width: fraction,
    height: fraction
  })
])

const ImageFields = {
  src: Schema.String.check(
    Schema.isMaxLength(APPROVAL_PRESENTATION_LIMITS.imageSrc),
    Schema.isPattern(INLINE_IMAGE)
  ),
  width: imageSide,
  height: imageSide,
  ring: ImageRingSchema
}

const PresentationImageSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PRESENTATION_IMAGE.none) }),
  Schema.Struct({ kind: Schema.Literal(PRESENTATION_IMAGE.image), ...ImageFields })
])

export const ApprovalPresentationSchema = Schema.Struct({
  attachments: Schema.Array(ApprovalAttachmentSchema).check(Schema.isMaxLength(500)),
  title: boundedText(APPROVAL_PRESENTATION_LIMITS.title),
  subject: presentationText(APPROVAL_PRESENTATION_LIMITS.subject),
  fields: Schema.Array(ApprovalPresentationFieldSchema).check(
    Schema.isMaxLength(APPROVAL_PRESENTATION_LIMITS.fields)
  ),
  body: PresentationBodySchema,
  approve_label: presentationText(APPROVAL_PRESENTATION_LIMITS.decisionLabel),
  reject_label: presentationText(APPROVAL_PRESENTATION_LIMITS.decisionLabel),
  note: presentationText(APPROVAL_PRESENTATION_LIMITS.note),
  why: presentationText(APPROVAL_PRESENTATION_LIMITS.why),
  grant_label: presentationText(APPROVAL_PRESENTATION_LIMITS.decisionLabel),
  grant_rule: presentationText(APPROVAL_PRESENTATION_LIMITS.grantRule),
  needs_grant: NeedsGrantSchema,
  editable: ApprovalEditableSchema,
  image: PresentationImageSchema
})

export type PreviousValue = typeof ApprovalPresentationFieldSchema.fields.from.Type
export type ApprovalPresentationField = typeof ApprovalPresentationFieldSchema.Type
export type ApprovalPresentationBody = Schema.Struct<typeof BodyFields>["Type"]
export type ApprovalPresentationEditable = typeof ApprovalPresentationEditableSchema.Type
export type ApprovalEditable = typeof ApprovalEditableSchema.Type
export type ImageRing = typeof ImageRingSchema.Type
export type ApprovalPresentationImage = Schema.Struct<typeof ImageFields>["Type"]
export type PresentationImage = typeof PresentationImageSchema.Type
export type ApprovalPresentationGrant = Schema.Struct<typeof GrantFields>["Type"]
export type NeedsGrant = typeof NeedsGrantSchema.Type
export type PresentationBody = typeof PresentationBodySchema.Type
export type PresentationText = typeof ApprovalPresentationSchema.fields.subject.Type
export type ApprovalAttachment = typeof ApprovalAttachmentSchema.Type
export type ApprovalPresentation = typeof ApprovalPresentationSchema.Type

export const VERIFY_OUTCOME_ACTION = "verify_outcome"

export function canDenyApprovalByReply(approval: { readonly action: string }): boolean {
  return approval.action !== VERIFY_OUTCOME_ACTION
}
