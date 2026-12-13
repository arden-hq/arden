import {
  validRecipient,
  type MailContent,
  type MailChange,
  type MailState,
  type MailAction
} from "@arden-hq/protocol/sessions/mail"
import { Context, Effect, Schema } from "effect"
import { storeErrorFields } from "../errors.js"

export class MailStoreError extends Schema.TaggedError<MailStoreError>()("MailStoreError", {
  ...storeErrorFields({
    operations: ["list", "get", "create", "change", "finish", "recover"],
    reasons: ["invalid", "not_found", "conflict", "corrupt", "storage", "unavailable"]
  })
}) {}

export const GmailDraftSchema = Schema.Struct({
  account: Schema.NonEmptyString,
  draft_id: Schema.NonEmptyString,
  message_id: Schema.NonEmptyString
})
export type GmailDraft = typeof GmailDraftSchema.Type

const ValidEmailSchema = Schema.String.check(
  Schema.makeFilter((v) => (validRecipient(v) ? undefined : "invalid"))
)
export const MailReplySchema = Schema.Struct({
  kind: Schema.Literal("gmail_reply_v1"),
  message_ref: Schema.NonEmptyString,
  reply_all: Schema.Boolean,
  account: ValidEmailSchema,
  original_thread_id: Schema.NonEmptyString,
  to: Schema.Array(ValidEmailSchema).check(Schema.isMinLength(1)),
  cc: Schema.Array(ValidEmailSchema),
  subject: Schema.String,
  in_reply_to: Schema.optionalKey(Schema.String),
  references: Schema.optionalKey(Schema.String)
})

export type MailReply = typeof MailReplySchema.Type

export const mailOperation = (
  action: MailAction,
  reply: MailReply | null
): "email_draft" | "email_send" | "email_reply" => {
  if (action === "save") return "email_draft"
  return reply === null ? "email_send" : "email_reply"
}

interface Origin {
  readonly sessionId: string
  readonly runId: string
  readonly toolCallId: string
}

export interface Composition extends Origin {
  readonly ref: string
  readonly revision: number
  readonly state: MailState
  readonly content: MailContent
  readonly reply: MailReply | null
  readonly gmail: GmailDraft | null
  readonly savedRevision: number | null
  readonly dispatchId: string | null
  readonly problem: string | null
}

export type MailOutcome =
  | { readonly state: "saved"; readonly gmail: GmailDraft }
  | { readonly state: "sent" }
  | { readonly state: "failed" | "uncertain"; readonly problem: string }

type Stored<A> = Effect.Effect<A, MailStoreError>
export class MailStore extends Context.Service<
  MailStore,
  {
    readonly create: (
      input: Origin & { readonly content: MailContent; readonly reply: MailReply | null }
    ) => Stored<Composition>
    readonly get: (sessionId: string, ref: string) => Stored<Composition>
    readonly list: (sessionId: string) => Stored<readonly Composition[]>
    readonly change: (sessionId: string, input: MailChange) => Stored<Composition>
    readonly finish: (draft: Composition, outcome: MailOutcome) => Stored<Composition>
    readonly interrupted: () => Stored<readonly Composition[]>
  }
>()("@arden-hq/server/persistence/mail/MailStore") {}
