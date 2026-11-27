import { decoderFor, strictEncoderFor } from "../common/boundary.js"
import { DismissInboxRequestSchema, InboxViewSchema, MarkInboxReadRequestSchema } from "./schema.js"

export { INBOX_ITEM_LIMIT, INBOX_ITEM_SOURCE, INBOX_SCOPE, INBOX_SPACE } from "./schema.js"
export type * from "./schema.js"

export const inboxDecoders = {
  view: decoderFor(InboxViewSchema, "Invalid Inbox response")
} as const

export const inboxRequests = {
  markRead: strictEncoderFor(MarkInboxReadRequestSchema, "Invalid Inbox read request"),
  dismiss: strictEncoderFor(DismissInboxRequestSchema, "Invalid Inbox dismiss request")
} as const

export const inboxRoutes = Object.freeze({
  view: "/inbox",
  markRead: "/inbox/read",
  dismiss: "/inbox/dismiss"
})
