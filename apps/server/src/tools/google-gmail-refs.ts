import { validRecipient } from "@arden-hq/protocol/sessions/mail"
import { gmailThreadUrl } from "@arden-hq/protocol/google"
import { Option, Schema } from "effect"

import { decodeOpaque, encodeOpaque } from "../lib/opaque-ref.js"
import { decodeGooglePageRef } from "./google-request.js"
import { passage, SOURCE_USE, unquotedEmail } from "./source-passage.js"
import { toolRefusal } from "./tool-failure.js"

const THREAD_REF_PREFIX = "gmail-thread~"
const MESSAGE_REF_SHAPE = /^[^\s:]+@[^\s:]+:[a-f0-9]+$/iu
const BATCH_CONCURRENCY = 4

export const GMAIL_REF_KIND = { thread: "thread", message: "message" } as const
export type GmailRefKind = (typeof GMAIL_REF_KIND)[keyof typeof GMAIL_REF_KIND]

export const gmailRefKind = (value: string): GmailRefKind | undefined => {
  if (value.startsWith(THREAD_REF_PREFIX)) return GMAIL_REF_KIND.thread
  return MESSAGE_REF_SHAPE.test(value) ? GMAIL_REF_KIND.message : undefined
}

export const messageRef = (account: string, id: string): string => `${account}:${id}`

export const threadRef = (account: string, id: string): string =>
  `${THREAD_REF_PREFIX}${encodeOpaque({ version: 1, account, id })}`

export const parseMessageRef = (
  value: string
): { readonly account: string; readonly id: string } => {
  const separator = value.lastIndexOf(":")
  const account = value.slice(0, separator)
  const id = value.slice(separator + 1)
  if (separator < 1 || !account.includes("@") || id === "" || /\s/u.test(id)) {
    throw toolRefusal(
      "Use the exact account-qualified message_ref returned by email_search.",
      "Invalid message reference"
    )
  }
  return { account, id }
}

const ThreadRefSchema = Schema.Struct({
  version: Schema.Literal(1),
  account: Schema.String,
  id: Schema.NonEmptyString
})

export const parseThreadRef = (
  value: string
): { readonly account: string; readonly id: string } => {
  const decoded = value.startsWith(THREAD_REF_PREFIX)
    ? Option.getOrUndefined(decodeOpaque(ThreadRefSchema, value.slice(THREAD_REF_PREFIX.length)))
    : undefined
  if (decoded === undefined || !validRecipient(decoded.account) || /\s/u.test(decoded.id)) {
    throw toolRefusal(
      "Use the exact thread_ref returned by email_thread_search or email_thread_read.",
      "Invalid thread reference"
    )
  }
  return { account: decoded.account, id: decoded.id }
}

export const parseGmailRef = (
  kind: GmailRefKind,
  value: string
): { readonly account: string; readonly id: string } =>
  kind === GMAIL_REF_KIND.thread ? parseThreadRef(value) : parseMessageRef(value)

export const threadPageRef = (
  threadReference: { readonly account: string; readonly id: string },
  offset: number
): string =>
  encodeOpaque({
    version: 1,
    resource: "thread_messages",
    account: threadReference.account,
    thread: threadReference.id,
    offset
  })

const ThreadPageRefSchema = Schema.Struct({
  version: Schema.Literal(1),
  resource: Schema.Literal("thread_messages"),
  account: Schema.String,
  thread: Schema.String,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})

export const decodeThreadPageRef = (
  value: string | undefined,
  threadReference: { readonly account: string; readonly id: string }
): number =>
  decodeGooglePageRef(
    ThreadPageRefSchema,
    value,
    "The Gmail page_ref is invalid or belongs to another thread.",
    (d) => d.account === threadReference.account && d.thread === threadReference.id
  )?.offset ?? 0

const DEFAULT_GMAIL_SEARCH_LIMIT = 8

export const GmailSearchLimitSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 50 })
).annotate({
  description: `Matches per page (1–50). Omit for an initial page of ${DEFAULT_GMAIL_SEARCH_LIMIT}; request a larger page for inventories and other broad searches. A continuation inherits its page size.`
})

const SearchPageRefSchema = Schema.Struct({
  version: Schema.Literal(1),
  resource: Schema.Literals(["messages", "threads"]),
  query: Schema.String,
  limit: GmailSearchLimitSchema,
  token: Schema.String,
  account: Schema.String
})

export const decodePageRef = (
  value: string | undefined,
  resource: "messages" | "threads",
  query: string,
  limit: number | undefined,
  accountRef: string | undefined
): { readonly token?: string; readonly accountRef?: string; readonly limit: number } => {
  const decoded = decodeGooglePageRef(
    SearchPageRefSchema,
    value,
    "The Gmail page_ref is invalid or belongs to another search.",
    (d) =>
      d.resource === resource &&
      d.query === query &&
      (limit === undefined || d.limit === limit) &&
      (accountRef === undefined || d.account === accountRef)
  )
  if (decoded !== undefined)
    return { token: decoded.token, accountRef: decoded.account, limit: decoded.limit }
  return {
    limit: limit ?? DEFAULT_GMAIL_SEARCH_LIMIT,
    ...(accountRef === undefined ? {} : { accountRef })
  }
}

export const inBatches = async <A, B>(
  values: ReadonlyArray<A>,
  operation: (value: A) => Promise<B>,
  signal: AbortSignal,
  throwOnAbort = false
): Promise<ReadonlyArray<PromiseSettledResult<B>>> => {
  const settled: Array<PromiseSettledResult<B>> = []
  for (let offset = 0; offset < values.length; offset += BATCH_CONCURRENCY) {
    if (throwOnAbort) signal.throwIfAborted()
    else if (signal.aborted) break
    settled.push(
      ...(await Promise.allSettled(values.slice(offset, offset + BATCH_CONCURRENCY).map(operation)))
    )
    if (throwOnAbort) signal.throwIfAborted()
  }
  return settled
}

export const emailSource = (
  input: {
    readonly kind: "message" | "thread"
    readonly ref: string
    readonly account: string
    readonly threadId: string
    readonly subject: string
    readonly from: string
    readonly receivedAt: string | null
  } & ({ readonly use: "read"; readonly body: string } | { readonly use: "found" })
): {
  at?: string
  excerpt?: string
  by?: string
  provider: string
  kind: "message" | "thread"
  ref: string
  title: string
  use: "read" | "found"
  href: string
} => {
  const excerpt = input.use === SOURCE_USE.read ? passage(unquotedEmail(input.body)) : undefined
  const by = input.from
    .replace(/\s*<[^>]*>\s*$/, "")
    .replace(/^"|"$/g, "")
    .trim()
  return {
    provider: "gmail",
    kind: input.kind,
    ref: input.ref,
    title: input.subject,
    use: input.use,
    href: gmailThreadUrl(input.account, input.threadId),
    ...(by.length === 0 ? {} : { by }),
    ...(excerpt === undefined ? {} : { excerpt }),
    ...(input.receivedAt === null ? {} : { at: input.receivedAt })
  }
}
