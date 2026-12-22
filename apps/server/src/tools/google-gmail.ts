import { validRecipient } from "@arden-hq/protocol/sessions/mail"
import { ToolExecutionError } from "@arden-hq/loop"
import { isFulfilled, isRejected } from "@arden-hq/std/attempt"
import { countOf } from "@arden-hq/std/count"
import { sha256Hex } from "@arden-hq/std/hash"
import { cutBytes, foldSpace } from "@arden-hq/std/text"
import { isWebProtocol, PUBLIC_WEB_URL, publicWebUrl, WEB_PROTOCOL } from "@arden-hq/std/url"
import { Schema } from "effect"

import type { CallEffects } from "../execution/tool-effect.js"
import { encodeOpaque } from "../lib/opaque-ref.js"
import type { LocalPathServices } from "../storage/local-paths.js"
import { defineServerTool, type ServerTool } from "./define.js"
import {
  connectedAccountEmails,
  defaultStr,
  optStr,
  optionalAccountRefSchema,
  requiredAccountRefDescription,
  strField,
  type GoogleToolConnections
} from "./google-accounts.js"
import { gmailAttachmentTool } from "./google-gmail-attachment.js"
import type { MailStore } from "../persistence/mail/store.js"
import { gmailDraftTool, saveCardDraft } from "./google-gmail-draft.js"
import {
  GMAIL_API,
  attachmentMetadata,
  boundedRenderedMessage,
  boundedThreadBody,
  chronologicalMessages,
  header,
  message,
  messageDate,
  payloadText,
  rawMessage,
  thread
} from "./google-gmail-mime.js"
import { gmailModifyTools } from "./google-gmail-modify.js"
import {
  GmailSearchLimitSchema,
  decodePageRef,
  decodeThreadPageRef,
  emailSource,
  inBatches,
  messageRef,
  parseMessageRef,
  parseThreadRef,
  threadPageRef,
  threadRef
} from "./google-gmail-refs.js"
import { gmailForwardTool } from "./google-gmail-draft.js"
import { gmailSend, gmailSendTools, localMessageId, rememberReply } from "./google-gmail-send.js"
import {
  decodeGoogle,
  googleReadMeta,
  googleWriteMeta,
  makeGoogleClient,
  optS,
  urlWith
} from "./google-request.js"
import type { SharedFileAccess } from "./shared-files.js"
import { passage, unquotedEmail } from "./source-passage.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import { approvalCard, opt, params } from "./tool-kit.js"
import { publicAddress, sendRequest } from "./web-fetch.js"

const MAX_THREAD_PAGE_CONTENT_BYTES = 36 * 1_024
const MAX_SEARCH_SNIPPET_BYTES = 160
const MAX_REDIRECTS = 3
const REQUEST_TIMEOUT_MS = 20_000
const ONE_CLICK_BODY = "List-Unsubscribe=One-Click"

const GmailIdsSchema = opt(Schema.Array(Schema.Struct({ id: Schema.NonEmptyString })))
const messageList = decodeGoogle(Schema.Struct({ messages: GmailIdsSchema, nextPageToken: optS }), {
  service: "gmail",
  label: "message list"
})
const threadList = decodeGoogle(Schema.Struct({ threads: GmailIdsSchema, nextPageToken: optS }), {
  service: "gmail",
  label: "thread list"
})

const mailHeaders = (payload: Parameters<typeof header>[0]) => ({
  from: header(payload, "From") ?? "",
  to: header(payload, "To") ?? "",
  cc: header(payload, "Cc") ?? "",
  subject: header(payload, "Subject") ?? "(no subject)"
})

const searchSnippet = (snippet: string): string =>
  cutBytes(foldSpace(snippet), MAX_SEARCH_SNIPPET_BYTES)

const renderAttachments = (files: ReturnType<typeof attachmentMetadata>): string =>
  [
    "Attachments:",
    ...files.map(
      (f) =>
        `${f.index}. ${f.filename} · ${f.mime_type} · ${f.byte_length === null ? "size unknown" : `${f.byte_length} bytes`}`
    )
  ].join("\n")

type UnsubscribeMethod =
  | { readonly kind: "one_click"; readonly url: URL }
  | {
      readonly kind: "mailto"
      readonly to: string
      readonly subject: string
      readonly body: string
    }
  | { readonly kind: "web_only"; readonly host: string }
  | { readonly kind: "none" }

const httpsUrl = (value: string): URL | undefined => {
  const page = publicWebUrl(value)
  return page.kind === PUBLIC_WEB_URL.ok && page.url.protocol === WEB_PROTOCOL.https
    ? page.url
    : undefined
}

const mailtoTarget = (value: string) => {
  if (!/^mailto:/iu.test(value)) return undefined
  try {
    const url = new URL(value)
    const to = decodeURIComponent(url.pathname)
    if (!validRecipient(to)) return undefined
    const flat = (text: string | null) =>
      text
        ?.replace(/[\r\n]+/gu, " ")
        .trim()
        .slice(0, 500) || "unsubscribe"
    return {
      to,
      subject: flat(url.searchParams.get("subject")),
      body: flat(url.searchParams.get("body"))
    }
  } catch {
    return undefined
  }
}

const unsubscribeMethod = (
  listUnsubscribe: string | undefined,
  listUnsubscribePost: string | undefined
): UnsubscribeMethod => {
  const targets = [...(listUnsubscribe ?? "").matchAll(/<([^<>]*)>/gu)].map((m) =>
    (m[1] ?? "").trim()
  )
  const url = targets.map(httpsUrl).find((candidate) => candidate !== undefined)
  if (/list-unsubscribe\s*=\s*one-click/iu.test(listUnsubscribePost ?? "") && url !== undefined)
    return { kind: "one_click", url }
  const mailto = targets.map(mailtoTarget).find((candidate) => candidate !== undefined)
  if (mailto !== undefined) return { kind: "mailto", ...mailto }
  for (const target of targets) {
    try {
      const parsed = new URL(target)
      if (isWebProtocol(parsed.protocol)) return { kind: "web_only", host: parsed.hostname }
    } catch {}
  }
  return { kind: "none" }
}

const postOneClick = async ({
  url,
  signal: callSignal,
  effects
}: {
  readonly url: URL
  readonly signal: AbortSignal
  readonly effects: CallEffects
}): Promise<{ readonly host: string }> => {
  const signal = AbortSignal.any([callSignal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
  let current = url
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (current.protocol !== WEB_PROTOCOL.https) {
      throw toolRefusal("The unsubscribe address must use https.", "Unsubscribe not https")
    }
    const address = await publicAddress(current, signal)
    effects.sent()
    const response = await sendRequest({
      url: current,
      address,
      method: "POST",
      body: ONE_CLICK_BODY,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "content-length": String(Buffer.byteLength(ONE_CLICK_BODY)),
        "user-agent": "Arden",
        accept: "*/*",
        "accept-encoding": "identity"
      },
      signal
    })
    response.cancel()
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers["location"]
      let next: URL | undefined
      if (typeof location === "string") {
        try {
          next = httpsUrl(new URL(location, current).href)
        } catch {}
      }
      if (next === undefined) {
        effects.failed()
        throw toolRefusal(
          "The sender redirected somewhere that is not a plain https address.",
          "Unsubscribe redirect"
        )
      }
      current = next
      continue
    }
    if (response.status >= 200 && response.status < 300) {
      effects.applied()
      return { host: current.hostname }
    }
    effects.failed()
    throw toolRefusal(
      `The sender's server answered HTTP ${response.status}, so the unsubscribe is not confirmed.`,
      `HTTP ${response.status}`
    )
  }
  effects.failed()
  throw toolRefusal("The sender redirected too many times.", "Too many redirects")
}

const unsubscribeRefusal = (method: UnsubscribeMethod): ToolExecutionError =>
  method.kind === "web_only"
    ? toolRefusal(
        `This sender offers only a web page (${method.host}) to unsubscribe. Arden does not open links from email; the user can open the message and use its unsubscribe link. Nothing was done.`,
        "Web page only"
      )
    : toolRefusal(
        "This message has no List-Unsubscribe header, so Arden cannot unsubscribe from it. Nothing was done.",
        "No unsubscribe header"
      )

export const makeGmailTools = ({
  google,
  drafts,
  paths,
  files
}: {
  readonly google: GoogleToolConnections
  readonly files: SharedFileAccess
  readonly paths: LocalPathServices
  readonly drafts?: MailStore["Service"]
}): ReadonlyArray<ServerTool> => {
  const call = makeGoogleClient(google, "gmail")
  const emails = connectedAccountEmails(google, "gmail")
  const SearchParametersSchema = Schema.toStandardSchemaV1(
    Schema.Struct({
      query: defaultStr(
        "Gmail search query, including Gmail operators such as from:, is:, and newer_than:. Narrow the query for targeted lookup. Defaults to newer_than:7d.",
        "newer_than:7d",
        1,
        2_048
      ),
      limit: opt(GmailSearchLimitSchema),
      account_ref: optionalAccountRefSchema("gmail", emails),
      page_ref: optStr(
        "Use the opaque next_page_ref from the same search tool when more matches are needed. Reuse the query and omit limit and account_ref to inherit them from the cursor.",
        1,
        8_192
      )
    })
  )

  const runSearch = async <Item, Source>(options: {
    readonly resource: "messages" | "threads"
    readonly input: {
      readonly query: string
      readonly limit?: number | undefined
      readonly account_ref?: string | undefined
      readonly page_ref?: string | undefined
    }
    readonly signal: AbortSignal
    readonly extract: (value: unknown) => {
      readonly ids: ReadonlyArray<string>
      readonly nextPageToken?: string | undefined
    }
    readonly fetchOne: (
      id: string,
      account: string
    ) => Promise<{ readonly found: Item; readonly source: Source }>
    readonly formatLine: (item: Item) => string
    readonly labels: {
      readonly singular: string
      readonly plural: string
      readonly empty: string
      readonly fallbackPreview: string
      readonly faultMessage: string
      readonly failedKey: string
    }
  }) => {
    const { resource, input, signal, labels } = options
    const page = decodePageRef(
      input.page_ref,
      resource,
      input.query,
      input.limit,
      input.account_ref
    )
    const listed = await call(
      urlWith(`${GMAIL_API}/${resource}`, {
        q: input.query,
        maxResults: String(page.limit),
        pageToken: page.token
      }),
      page.accountRef,
      signal
    )
    const { ids, nextPageToken } = options.extract(listed.value)
    const settled = await inBatches(
      ids,
      (id) => options.fetchOne(id, listed.account.email),
      signal,
      true
    )
    const hits = settled.flatMap((item) => (isFulfilled(item) ? [item.value] : []))
    const items = hits.map((hit) => hit.found)
    const source_refs = hits.map((hit) => hit.source)
    const failures = settled.filter(isRejected)
    if (items.length === 0 && failures.length > 0) {
      const failure = failures[0]?.reason
      throw failure instanceof ToolExecutionError
        ? failure
        : toolFault(labels.faultMessage, "Gmail unavailable")
    }
    const failureReasons = [
      ...new Set(
        failures.map((item) =>
          item.reason instanceof ToolExecutionError
            ? (item.reason.preview ?? labels.fallbackPreview)
            : labels.fallbackPreview
        )
      )
    ]
    const nextPageRef =
      nextPageToken === undefined
        ? null
        : encodeOpaque({
            version: 1,
            resource,
            account: listed.account.email,
            query: input.query,
            limit: page.limit,
            token: nextPageToken
          })
    const lines = items.length === 0 ? [labels.empty] : items.map(options.formatLine)
    if (failures.length > 0) {
      lines.unshift(
        `Partial results: ${failures.length} of ${ids.length} matching ${labels.plural} could not be loaded (${failureReasons.join(", ")}).`
      )
    }
    if (nextPageRef !== null) lines.push(`Next page_ref: ${nextPageRef}`)
    return {
      host: { source_refs },
      result: lines.join("\n\n"),
      preview: `${countOf(items.length, labels.singular)}${failures.length === 0 ? "" : " (partial)"}`,
      data: {
        account_ref: listed.account.email,
        [resource]: items,
        source_refs,
        next_page_ref: nextPageRef,
        incomplete: failures.length > 0,
        [labels.failedKey]: failures.length,
        failure_reasons: failureReasons
      }
    }
  }

  const readUnsubscribeHeaders = async (messageReference: string, signal: AbortSignal) => {
    const ref = parseMessageRef(messageReference)
    const response = await call(
      urlWith(`${GMAIL_API}/messages/${encodeURIComponent(ref.id)}`, {
        format: "metadata",
        metadataHeaders: ["From", "Subject", "List-Unsubscribe", "List-Unsubscribe-Post"]
      }),
      ref.account,
      signal
    )
    const original = message(response.value)
    if (original.id !== ref.id) {
      throw toolRefusal("Gmail returned a different message.", "Invalid Gmail response")
    }
    return {
      account: response.account.email,
      from: header(original.payload, "From") ?? "",
      subject: header(original.payload, "Subject") ?? "(no subject)",
      method: unsubscribeMethod(
        header(original.payload, "List-Unsubscribe"),
        header(original.payload, "List-Unsubscribe-Post")
      )
    }
  }

  return [
    defineServerTool({
      name: "email_search",
      summary: "Searches your email.",
      discovery: { group: "email" },
      description:
        "Search individual Gmail messages with Gmail query syntax; the default query is the last 7 days. Returns message_ref values for email_read, email_reply, email_forward, email_draft, email_attachment_save and email_unsubscribe, and thread_ref values for email_thread_read, email_update and email_trash. Use email_thread_search for one result per conversation.",
      parameters: SearchParametersSchema,
      metadata: googleReadMeta("gmail", "Search Gmail", "Search connected Gmail accounts."),
      execute: (input, ctx) =>
        runSearch({
          resource: "messages",
          input,
          signal: ctx.signal,
          extract: (value) => {
            const parsed = messageList(value)
            return {
              ids: (parsed.messages ?? []).map((item) => item.id),
              nextPageToken: parsed.nextPageToken
            }
          },
          fetchOne: async (id, account) => {
            const res = await call(
              urlWith(`${GMAIL_API}/messages/${encodeURIComponent(id)}`, {
                format: "metadata",
                metadataHeaders: ["From", "To", "Subject"]
              }),
              account,
              ctx.signal
            )
            const item = message(res.value)
            const hdr = mailHeaders(item.payload)
            const found = {
              message_ref: messageRef(account, item.id),
              thread_ref: threadRef(account, item.threadId),
              from: hdr.from,
              to: hdr.to,
              subject: hdr.subject,
              received_at: messageDate(item.internalDate),
              snippet: item.snippet ?? ""
            }
            return {
              found,
              source: emailSource({
                use: "found",
                kind: "message",
                ref: found.message_ref,
                account,
                threadId: item.threadId,
                subject: found.subject,
                from: found.from,
                receivedAt: found.received_at
              })
            }
          },
          formatLine: (item) =>
            [
              `message_ref: ${item.message_ref}`,
              `Subject: ${item.subject}`,
              `From: ${item.from}`,
              `Thread: ${item.thread_ref}`,
              `${item.received_at ?? "Unknown date"} · ${searchSnippet(item.snippet)}`
            ].join("\n"),
          labels: {
            singular: "email",
            plural: "emails",
            empty: "No matching email.",
            fallbackPreview: "Gmail message unavailable",
            faultMessage: "Gmail messages could not be loaded.",
            failedKey: "failed_message_count"
          }
        })
    }),
    defineServerTool({
      name: "email_thread_search",
      summary: "Searches your email conversations.",
      discovery: { group: "email" },
      description:
        "Search distinct Gmail conversations with Gmail query syntax; the default query is the last 7 days. Returns one thread_ref per conversation, for email_thread_read, email_update and email_trash. Use email_search when individual matching messages matter.",
      parameters: SearchParametersSchema,
      metadata: googleReadMeta(
        "gmail",
        "Search Gmail Threads",
        "Search connected Gmail conversations."
      ),
      execute: (input, ctx) =>
        runSearch({
          resource: "threads",
          input,
          signal: ctx.signal,
          extract: (value) => {
            const parsed = threadList(value)
            return {
              ids: (parsed.threads ?? []).map((item) => item.id),
              nextPageToken: parsed.nextPageToken
            }
          },
          fetchOne: async (id, account) => {
            const res = await call(
              urlWith(`${GMAIL_API}/threads/${encodeURIComponent(id)}`, {
                format: "metadata",
                metadataHeaders: ["From", "To", "Cc", "Subject"]
              }),
              account,
              ctx.signal
            )
            const item = thread(res.value)
            if (item.id !== id) {
              throw toolRefusal("Gmail returned a different thread.", "Invalid Gmail response")
            }
            const messages = chronologicalMessages(item.messages)
            const latest = messages.at(-1)
            const hdr = mailHeaders(latest?.payload)
            const found = {
              thread_ref: threadRef(account, item.id),
              subject: hdr.subject,
              message_count: messages.length,
              latest_from: hdr.from,
              latest_at: messageDate(latest?.internalDate),
              snippet: latest?.snippet ?? item.snippet ?? ""
            }
            return {
              found,
              source: emailSource({
                use: "found",
                kind: "thread",
                ref: found.thread_ref,
                account,
                threadId: item.id,
                subject: found.subject,
                from: found.latest_from,
                receivedAt: found.latest_at
              })
            }
          },
          formatLine: (item) =>
            [
              `[${item.thread_ref}] ${item.subject}`,
              `${countOf(item.message_count, "message")} · Latest from: ${item.latest_from || "unknown"}`,
              `${item.latest_at ?? "Unknown date"} · ${searchSnippet(item.snippet)}`
            ].join("\n"),
          labels: {
            singular: "thread",
            plural: "threads",
            empty: "No matching email threads.",
            fallbackPreview: "Gmail thread unavailable",
            faultMessage: "Gmail threads could not be loaded.",
            failedKey: "failed_thread_count"
          }
        })
    }),
    defineServerTool({
      name: "email_read",
      summary: "Reads an email.",
      discovery: { group: "email" },
      description:
        "Read headers, attachment names, and up to 200,000 characters of body for one Gmail message_ref. Use email_thread_read to read the complete conversation in chronological order.",
      parameters: params({
        message_ref: strField(
          "Exact account-qualified message_ref returned by email_search or email_thread_read.",
          3,
          1_024
        )
      }),
      metadata: googleReadMeta("gmail", "Read Email", "Read this Gmail message.", {
        background: true
      }),
      execute: async (input, ctx) => {
        const ref = parseMessageRef(input.message_ref)
        const response = await call(
          urlWith(`${GMAIL_API}/messages/${encodeURIComponent(ref.id)}`, { format: "full" }),
          ref.account,
          ctx.signal
        )
        const item = message(response.value)
        if (item.id !== ref.id) {
          throw toolRefusal("Gmail returned a different message.", "Invalid Gmail response")
        }
        rememberReply(ctx.run.observations, response.account.email, item)
        const content = await payloadText(item.payload, ctx.signal)
        const details = {
          message_ref: input.message_ref,
          thread_ref: threadRef(response.account.email, item.threadId),
          ...mailHeaders(item.payload),
          received_at: messageDate(item.internalDate),
          body: content.text,
          attachments: content.attachments,
          attachment_details: attachmentMetadata(item.payload)
        }
        const source_refs = [
          emailSource({
            use: "read",
            kind: "message",
            ref: input.message_ref,
            account: response.account.email,
            threadId: item.threadId,
            subject: details.subject,
            from: details.from,
            body: details.body,
            receivedAt: details.received_at
          })
        ]
        return {
          host: { source_refs },
          result: [
            `From: ${details.from}`,
            `To: ${details.to}`,
            ...(details.cc === "" ? [] : [`Cc: ${details.cc}`]),
            `Subject: ${details.subject}`,
            `Thread: ${details.thread_ref}`,
            "",
            details.body,
            ...(details.attachments.length === 0
              ? []
              : ["", renderAttachments(details.attachment_details)])
          ].join("\n"),
          preview: details.subject,
          data: { ...details, source_refs }
        }
      }
    }),
    defineServerTool({
      name: "email_thread_read",
      summary: "Reads an email conversation.",
      discovery: { group: "email" },
      description:
        "Read one chronological Gmail conversation page, capped near 36 KiB with each message body capped at 16 KiB. Continue with next_page_ref when present; use email_read when only one message is needed.",
      parameters: params({
        thread_ref: strField(
          "Exact thread_ref returned by email_search, email_thread_search, or email_thread_read.",
          3,
          2_048
        ),
        page_ref: optStr(
          "Opaque next_page_ref returned by email_thread_read for this same thread.",
          1,
          8_192
        )
      }),
      metadata: googleReadMeta("gmail", "Read Gmail Thread", "Read this Gmail conversation.", {
        background: true
      }),
      execute: async (input, ctx) => {
        const ref = parseThreadRef(input.thread_ref)
        const offset = decodeThreadPageRef(input.page_ref, ref)
        const response = await call(
          urlWith(`${GMAIL_API}/threads/${encodeURIComponent(ref.id)}`, { format: "full" }),
          ref.account,
          ctx.signal
        )
        const item = thread(response.value)
        if (item.id !== ref.id) {
          throw toolRefusal("Gmail returned a different thread.", "Invalid Gmail response")
        }
        const originals = chronologicalMessages(item.messages)
        const messages = await Promise.all(
          originals.map(async (entry) => {
            const content = await payloadText(entry.payload, ctx.signal)
            const body = boundedThreadBody(content.text)
            return {
              message_ref: messageRef(response.account.email, entry.id),
              ...mailHeaders(entry.payload),
              received_at: messageDate(entry.internalDate),
              body: body.text,
              body_truncated: body.truncated,
              attachments: content.attachments,
              attachment_details: attachmentMetadata(entry.payload)
            }
          })
        )
        if (messages.length === 0) {
          throw toolRefusal("Gmail returned an empty thread.", "Invalid Gmail response")
        }
        if (offset >= messages.length) {
          throw toolRefusal(
            "The Gmail page_ref starts beyond this thread.",
            "Invalid page reference"
          )
        }
        const rendered: string[] = []
        const pageMessages: typeof messages = []
        let renderedBytes = 0
        let outputTruncated = false
        for (const [position, entry] of messages.slice(offset).entries()) {
          const bounded = boundedRenderedMessage(
            [
              `Message ${offset + position + 1} of ${messages.length}`,
              `message_ref: ${entry.message_ref}`,
              `From: ${entry.from}`,
              `To: ${entry.to}`,
              ...(entry.cc === "" ? [] : [`Cc: ${entry.cc}`]),
              `Date: ${entry.received_at ?? "Unknown date"}`,
              `Subject: ${entry.subject}`,
              ...(entry.attachments.length === 0
                ? []
                : [renderAttachments(entry.attachment_details)]),
              "",
              entry.body
            ].join("\n")
          )
          const sepBytes = rendered.length === 0 ? 0 : Buffer.byteLength("\n\n---\n\n", "utf8")
          const entryBytes = Buffer.byteLength(bounded.text, "utf8")
          if (
            rendered.length > 0 &&
            renderedBytes + sepBytes + entryBytes > MAX_THREAD_PAGE_CONTENT_BYTES
          ) {
            break
          }
          rendered.push(bounded.text)
          pageMessages.push(entry)
          renderedBytes += sepBytes + entryBytes
          outputTruncated ||= entry.body_truncated || bounded.truncated
        }
        const nextOffset = offset + pageMessages.length
        for (const entry of originals.slice(offset, nextOffset)) {
          if (entry.threadId === item.id)
            rememberReply(ctx.run.observations, response.account.email, entry)
        }
        const nextPageRef = nextOffset < messages.length ? threadPageRef(ref, nextOffset) : null
        const subject = messages.at(-1)?.subject ?? "(no subject)"
        const newest =
          [...pageMessages]
            .reverse()
            .find((entry) => passage(unquotedEmail(entry.body)) !== undefined) ??
          pageMessages.at(-1)
        if (newest === undefined) {
          throw toolRefusal("Gmail returned an empty thread.", "Invalid Gmail response")
        }
        const source_refs = [
          emailSource({
            use: "read",
            kind: "thread",
            ref: input.thread_ref,
            account: response.account.email,
            threadId: item.id,
            subject: messages[0]?.subject ?? subject,
            from: newest.from,
            body: newest.body,
            receivedAt: newest.received_at
          })
        ]
        return {
          host: { source_refs },
          result: [
            rendered.join("\n\n---\n\n"),
            ...(nextPageRef === null ? [] : [`Next page_ref: ${nextPageRef}`])
          ].join("\n\n"),
          preview: `${subject} · messages ${offset + 1}-${nextOffset} of ${messages.length}`,
          data: {
            account_ref: response.account.email,
            thread_ref: input.thread_ref,
            message_count: messages.length,
            page_start: offset,
            page_message_count: pageMessages.length,
            messages: pageMessages.map(({ body: _body, ...summary }) => summary),
            next_page_ref: nextPageRef,
            has_more: nextPageRef !== null,
            output_truncated: outputTruncated,
            source_refs
          }
        }
      }
    }),
    gmailAttachmentTool({ google, emails, paths, files }),
    ...gmailSendTools({
      drafts,
      google,
      emails,
      files,
      saveDraft: (request) => saveCardDraft({ google, ...request })
    }),
    gmailForwardTool({ google, emails, files }),
    gmailDraftTool({ google, emails, files, drafts }),
    ...gmailModifyTools({ google, emails }),
    defineServerTool({
      name: "email_unsubscribe",
      summary: "Unsubscribes you from a sender.",
      discovery: { group: "email_organize" },
      description:
        "Unsubscribe from a mailing list using the message's own List-Unsubscribe header: a one-click HTTPS request, or an email to the sender's mailto address. If the message offers neither, nothing is done and Arden never opens a web page.",
      parameters: params({
        message_ref: strField(
          requiredAccountRefDescription(
            "gmail",
            "Exact account-qualified message_ref of a message from the sender, returned by email_search or email_thread_read.",
            emails
          ),
          3,
          1_024
        )
      }),
      metadata: googleWriteMeta(
        "gmail",
        "Unsubscribe from Email",
        "Unsubscribe from this sender.",
        { concurrency_group: "gmail_write", destructive: true }
      ),
      approvalPrompt: async (input, ctx) => {
        const found = await readUnsubscribeHeaders(input.message_ref, ctx.signal)
        if (found.method.kind === "web_only" || found.method.kind === "none") {
          throw unsubscribeRefusal(found.method)
        }
        const methodText =
          found.method.kind === "one_click"
            ? `One-click request to ${found.method.url.hostname}`
            : `Email to ${found.method.to}`
        return approvalCard({
          preview: `Unsubscribe from ${found.from}`,
          title: "Unsubscribe from this sender?",
          approve_label: "Unsubscribe",
          fields: [
            ["Account", found.account],
            ["Sender", found.from || "(unknown)"],
            ["Message", found.subject],
            ["Method", methodText]
          ]
        })
      },
      execute: async (input, ctx, effects) => {
        const found = await readUnsubscribeHeaders(input.message_ref, ctx.signal)
        const { method } = found
        if (method.kind === "one_click") {
          await effects.target({
            source: "gmail",
            objectId: `list-unsubscribe:${sha256Hex(method.url.href)}`,
            title: found.from || found.subject
          })
          const done = await postOneClick({ url: method.url, signal: ctx.signal, effects })
          return {
            result: `Unsubscribed from ${found.from} through a one-click request to ${done.host}.`,
            preview: `Unsubscribed (${done.host})`,
            data: { account_ref: found.account, method: "one_click", host: done.host }
          }
        }
        if (method.kind === "mailto") {
          const sent = await gmailSend({
            google,
            revalidateAction: ctx.run.revalidateAction,
            account: found.account,
            subject: method.subject,
            body: {
              raw: await rawMessage({
                signal: ctx.signal,
                sender: found.account,
                to: [method.to],
                subject: method.subject,
                body: method.body,
                html: false,
                messageId: localMessageId(ctx.toolCallId)
              })
            },
            signal: ctx.signal,
            effects
          })
          return {
            result: `Unsubscribed from ${found.from} by emailing ${method.to}.`,
            preview: `Emailed ${method.to}`,
            data: {
              account_ref: found.account,
              method: "mailto",
              recipient: method.to,
              message_ref: messageRef(found.account, sent.id),
              thread_ref: threadRef(found.account, sent.threadId)
            }
          }
        }
        throw unsubscribeRefusal(method)
      }
    })
  ]
}
