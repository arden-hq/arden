import { Schema } from "effect"

const line = (max: number) =>
  Schema.String.check(Schema.isMaxLength(max), Schema.isPattern(/^[^\r\n]*$/u))

export const MailContentSchema = Schema.Struct({
  account: line(320),
  to: line(16_100),
  cc: line(16_100),
  subject: line(998),
  body: Schema.String.check(Schema.isMaxLength(200_000))
})
export type MailContent = typeof MailContentSchema.Type

export const MailStateSchema = Schema.Literals([
  "draft",
  "saving",
  "sending",
  "uncertain",
  "sent",
  "discarded"
])
export type MailState = typeof MailStateSchema.Type

const ref = Schema.String.check(Schema.isPattern(/^mail~[a-z0-9]{6,12}$/u))
const revision = Schema.Int.check(Schema.isGreaterThan(0))
export const MailActionSchema = Schema.Literals(["save", "send"])
export type MailAction = typeof MailActionSchema.Type

export const MailCardSchema = Schema.Struct({
  ref,
  revision,
  state: MailStateSchema,
  kind: Schema.Literals(["message", "reply", "reply_all"]),
  content: MailContentSchema,
  actions: Schema.Array(MailActionSchema),
  accounts: Schema.Array(Schema.NonEmptyString),
  gmail: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("local") }),
    Schema.Struct({
      kind: Schema.Literal("saved"),
      href: Schema.NonEmptyString,
      current: Schema.Boolean
    })
  ]),
  problem: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("none") }),
    Schema.Struct({ kind: Schema.Literal("problem"), text: Schema.String })
  ])
})
export type MailCard = typeof MailCardSchema.Type
export const MailListSchema = Schema.Struct({ drafts: Schema.Array(MailCardSchema) })
export type MailList = typeof MailListSchema.Type
export const MailChangeSchema = Schema.Struct({
  ref,
  revision,
  action: Schema.Literals(["edit", "discard", "save", "send"]),
  content: MailContentSchema
})
export type MailChange = typeof MailChangeSchema.Type
