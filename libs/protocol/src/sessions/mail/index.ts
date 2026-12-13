import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../../common/boundary.js"
import { encodeSegment, routeSegment } from "../../common/routes.js"
import { MailListSchema, MailCardSchema, MailChangeSchema, MailContentSchema } from "./schema.js"

export type * from "./schema.js"

export const mailRoute = routeFor(
  routeSegment(),
  (sessionId) => `/sessions/${encodeSegment(sessionId)}/email-drafts`,
  "Invalid email drafts route"
)
export const mailDecoders = {
  list: decoderFor(MailListSchema, "Invalid email drafts"),
  change: decoderFor(MailCardSchema, "Invalid email draft")
} as const

export const mailRequests = {
  change: strictEncoderFor(MailChangeSchema, "Invalid email draft change")
} as const
export const isMailContent = Schema.is(MailContentSchema)
export const isMailBuffer = Schema.is(
  Schema.Struct({
    revision: Schema.Int,
    content: Schema.Struct({
      account: Schema.String,
      to: Schema.String,
      cc: Schema.String,
      subject: Schema.String,
      body: Schema.String
    })
  })
)

export const validRecipient = (address: string): boolean =>
  address.length <= 320 &&
  /^[^@\s,;<>:"()\\\u0000-\u001f\u007f]+@[^@\s,;<>:"()\\\u0000-\u001f\u007f]+$/u.test(address)

export const ccRecipients = (cc: string): readonly string[] =>
  cc.trim() === "" ? [] : cc.split(",").map((address) => address.trim())

export const mailAddressProblem = (
  content: typeof MailContentSchema.Type,
  kind: (typeof MailCardSchema.Type)["kind"] = "message"
): string | undefined => {
  const to = ccRecipients(content.to)
  if (kind === "message" && (to.length > 1 || !to.every(validRecipient)))
    return "Enter one email address in To."
  const cc = ccRecipients(content.cc)
  if (kind !== "message" && (!to.every(validRecipient) || to.length + cc.length > 50))
    return "Check the reply addresses."
  if (!cc.every(validRecipient)) return "Separate Cc email addresses with commas."
  if (cc.length > 49) return "Use up to 49 Cc addresses."
  return undefined
}
