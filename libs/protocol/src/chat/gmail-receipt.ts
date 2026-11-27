import { Schema } from "effect"
import { IsoDateTimeStringSchema, withExtras } from "../common/schema.js"

export const GmailSendReceiptSchema = withExtras({
  kind: Schema.Literal("gmail_send_v1"),
  provider_message_id: Schema.NonEmptyString,
  provider_thread_id: Schema.NonEmptyString,
  recipient: Schema.NonEmptyString,
  confirmed_at: IsoDateTimeStringSchema
})

export type GmailSendReceipt = typeof GmailSendReceiptSchema.Type
