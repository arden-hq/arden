import { validRecipient } from "@arden-hq/protocol/sessions/mail"
import { PauseRequested, type ToolContext, type ToolResultOutput } from "@arden-hq/loop"
import { EDITABLE_KIND, type ApprovalPresentationEditable } from "@arden-hq/protocol/chat"
import { gmailThreadUrl } from "@arden-hq/protocol/google"
import { sameJson } from "@arden-hq/std/json"
import { countOf } from "@arden-hq/std/count"
import { sha256Base64Url } from "@arden-hq/std/hash"
import { DateTime, Option, Schema } from "effect"

import { gmailThreadTarget } from "../signals/adapters/gmail.js"
import type { CallEffects } from "../execution/tool-effect.js"
import { MailReplySchema, type MailStore, type GmailDraft } from "../persistence/mail/store.js"
import {
  withComposition,
  compositionStamp,
  localDraftRef,
  compositionReply,
  type Proposal
} from "./mail-composition.js"
import { gmailWrite } from "./google-gmail-write.js"
import type { JsonObject } from "../persistence/json.js"
import type { ApprovalPresentationDraft } from "../persistence/tools/approval-draft.js"
import { TOOL_OUTCOME_UNCERTAIN } from "../persistence/tools/store.js"
import type { ApprovalEditLine, ServerApprovalEdits } from "./approval-edits.js"
import { defineServerTool, type ServerTool, type ServerToolMetadataInput } from "./define.js"
import {
  requiredAccountRefSchema,
  strField,
  strList,
  type GoogleToolConnections
} from "./google-accounts.js"
import type { DraftMessage } from "./google-gmail-draft.js"
import {
  GMAIL_API,
  MAX_BODY_CHARS,
  MAX_EMAIL_ATTACHMENT_BYTES,
  header,
  mailboxAddresses,
  message,
  normalizeMessageId,
  normalizeReferences,
  rawMessage,
  uniqueAddresses,
  type MessageAttachment
} from "./google-gmail-mime.js"
import { messageRef, parseMessageRef, threadRef } from "./google-gmail-refs.js"
import { googleWriteMeta, makeGoogleClient, urlWith } from "./google-request.js"
import type { ServerRunContext } from "./run-context.js"
import {
  FileRefSchema,
  preparedFilesApproval,
  type FileRef,
  type SharedFileAccess
} from "./shared-files.js"
import { toolRefusal } from "./tool-failure.js"
import { approvalCard, defaultBool, jsonArguments, opt, optDesc, params } from "./tool-kit.js"

export const MAX_RECIPIENTS = 50
const APPROVAL_RECIPIENT_FIELD_CHARS = 4_000
const GMAIL_REPLY_CARD = "gmail_reply_v1"

export const SEND_EDITABLE_FIELDS = ["subject", "body", "omit_attachments"] as const
export const REPLY_EDITABLE_FIELDS = ["body", "omit_attachments"] as const

const mailEditable =
  (fields: ReadonlyArray<string>) =>
  (input: unknown, account: string): ApprovalPresentationEditable => ({
    kind: EDITABLE_KIND.mailDraft,
    fields,
    arguments: jsonArguments(input),
    account
  })

const sendEditable = mailEditable(SEND_EDITABLE_FIELDS)
const replyEditable = mailEditable(REPLY_EDITABLE_FIELDS)

export const MAIL_EDIT_FIELD = {
  subject: "subject",
  body: "body",
  omit_attachments: "omit_attachments"
} as const
type MailEditField = (typeof MAIL_EDIT_FIELD)[keyof typeof MAIL_EDIT_FIELD]

interface MailEditLine extends ApprovalEditLine {
  readonly field: MailEditField
}

interface MailWords {
  readonly subject?: string
  readonly body: string
  readonly omit_attachments?: ReadonlyArray<number>
}

export const mailEditLines = (
  requested: MailWords,
  edited: MailWords
): ReadonlyArray<MailEditLine> => {
  const lines: Array<MailEditLine> = []
  if (
    requested.subject !== undefined &&
    edited.subject !== undefined &&
    requested.subject !== edited.subject
  ) {
    lines.push({
      field: MAIL_EDIT_FIELD.subject,
      label: "Subject",
      from: `"${requested.subject}"`,
      to: `"${edited.subject}"`
    })
  }
  if (requested.body !== edited.body) {
    lines.push({
      field: MAIL_EDIT_FIELD.body,
      label: "Message",
      from: `"${requested.body}"`,
      to: `"${edited.body}"`
    })
  }
  if (
    JSON.stringify(requested.omit_attachments ?? []) !==
    JSON.stringify(edited.omit_attachments ?? [])
  ) {
    const formatOmit = (list: ReadonlyArray<number> | undefined) =>
      (list ?? []).map((index) => String(index + 1)).join(", ") || "None"
    lines.push({
      field: MAIL_EDIT_FIELD.omit_attachments,
      label: "Omitted attachments",
      from: formatOmit(requested.omit_attachments),
      to: formatOmit(edited.omit_attachments)
    })
  }
  return lines
}

export const bodyProblem = (input: { readonly body: string }): string | undefined =>
  input.body.trim() === "" ? "An email needs words in its body." : undefined

const SEND_APPROVAL_EDITS: ServerApprovalEdits<MailWords & { readonly subject: string }> = {
  fields: (requested) => (requested["html"] === true ? [] : SEND_EDITABLE_FIELDS),
  check: (input) =>
    (/[\r\n]/u.test(input.subject) ? "Email subjects cannot contain line breaks." : undefined) ??
    bodyProblem(input),
  describe: mailEditLines
}

const REPLY_APPROVAL_EDITS: ServerApprovalEdits<MailWords> = {
  fields: REPLY_EDITABLE_FIELDS,
  check: bodyProblem,
  describe: mailEditLines
}
export const mailApprovalData = <A>(
  schema: Schema.Top & { readonly Type: A },
  data: unknown,
  message: string
): A => {
  const decoded = Option.getOrUndefined(
    Schema.decodeUnknownOption(schema as Schema.Decoder<A>)(data)
  )
  if (decoded === undefined) throw toolRefusal(message, "Approval mismatch")
  return decoded
}

export const mailFiles = (
  files: SharedFileAccess,
  toolName: string,
  ctx: ToolContext<ServerRunContext>,
  intent: JsonObject,
  refs: ReadonlyArray<FileRef> = [],
  omit?: ReadonlyArray<number>
): Promise<ReadonlyArray<MessageAttachment>> =>
  gmailFilesForExecution({
    omit,
    services: files,
    ctx,
    refs,
    key: `${toolName}:${ctx.approval?.requestedToolCallId ?? ctx.toolCallId}`,
    intent
  })

export const EmailAttachmentsSchema = optDesc(
  Schema.Array(FileRefSchema).check(Schema.isMaxLength(100)),
  "Files to attach: a chat attachment number, saved file name, or allowed local path. Use chat_files_list to find reusable file references. Up to 25 MiB total."
)

export const OmitAttachmentsSchema = optDesc(
  Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 499 }))).check(
    Schema.isMaxLength(500)
  ),
  "Set by the approval card when the user removes an attachment: zero-based positions in attachments to leave out. Do not set it; leave a file out of attachments instead."
)

const recipientPresentationFields = (
  label: "To" | "Cc",
  recipients: ReadonlyArray<string>
): ReadonlyArray<{ readonly label: string; readonly value: string }> => {
  const chunks: string[] = []
  let current = ""
  for (const recipient of recipients) {
    const candidate = current === "" ? recipient : `${current}, ${recipient}`
    if (candidate.length <= APPROVAL_RECIPIENT_FIELD_CHARS) current = candidate
    else {
      if (current !== "") chunks.push(current)
      current = recipient
    }
  }
  if (current !== "") chunks.push(current)
  return chunks.map((value, index) => ({
    label: index === 0 ? label : `${label} ${index + 1}`,
    value
  }))
}

type MailFileRequest = {
  readonly omit?: ReadonlyArray<number> | undefined
  readonly services: SharedFileAccess
  readonly ctx: ToolContext<ServerRunContext>
  readonly refs: ReadonlyArray<FileRef>
  readonly key: string
  readonly intent: JsonObject
}

const gmailFilesCard = async ({
  services,
  ctx,
  refs,
  key,
  intent
}: MailFileRequest): Promise<{
  readonly attachments: NonNullable<ApprovalPresentationDraft["attachments"]>
  readonly data: JsonObject
}> => {
  const files =
    refs.length === 0
      ? []
      : await services.prepare({ ctx, refs, key, maxBytes: MAX_EMAIL_ATTACHMENT_BYTES })
  return {
    attachments: files.map((file, index) => ({
      kind: "file" as const,
      index,
      name: file.name,
      media_type: file.media_type,
      size: file.size
    })),
    data: { shared_files: preparedFilesApproval({ key, refs, files, intent }) }
  }
}

const gmailFilesForExecution = async ({
  services,
  ctx,
  refs,
  key,
  intent,
  omit = []
}: MailFileRequest): Promise<ReadonlyArray<MessageAttachment>> => {
  if (refs.length === 0 && ctx.approval === undefined && omit.length === 0) return []
  const files = await services.forExecution({
    ctx,
    refs,
    key,
    intent,
    maxBytes: MAX_EMAIL_ATTACHMENT_BYTES
  })
  if (omit.some((index) => !Number.isInteger(index) || index < 0 || index >= files.length))
    throw toolRefusal("An omitted attachment is not on this email.", "Invalid attachment selection")
  return files.filter((_, index) => !omit.includes(index))
}

const SentMessageSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  threadId: Schema.NonEmptyString
})

export const gmailSend = async ({
  google,
  account,
  subject,
  body,
  signal,
  effects,
  draft,
  revalidateAction
}: {
  readonly google: GoogleToolConnections
  readonly account: string
  readonly subject: string
  readonly body: { readonly raw: string; readonly threadId?: string }
  readonly draft?: GmailDraft | undefined
  readonly revalidateAction: ServerRunContext["revalidateAction"]
  readonly signal: AbortSignal
  readonly effects: CallEffects
}): Promise<{ readonly id: string; readonly threadId: string; readonly confirmedAt: string }> => {
  const title = subject || "(no subject)"
  if (body.threadId !== undefined)
    await effects.target({
      ...gmailThreadTarget(body.threadId),
      title,
      href: gmailThreadUrl(account, body.threadId)
    })
  const sent = await gmailWrite({
    google,
    account,
    action: "send",
    message: body,
    draft,
    signal,
    effects,
    revalidateAction
  })
  const decoded = Schema.decodeUnknownOption(SentMessageSchema)(sent)
  if (
    Option.isNone(decoded) ||
    (body.threadId !== undefined && decoded.value.threadId !== body.threadId)
  ) {
    effects.sent()
    throw new PauseRequested(TOOL_OUTCOME_UNCERTAIN)
  }
  effects.applied()
  if (body.threadId === undefined)
    await effects.created({
      source: "gmail",
      objectId: decoded.value.id,
      title,
      href: gmailThreadUrl(account, decoded.value.threadId)
    })
  return {
    id: decoded.value.id,
    threadId: decoded.value.threadId,
    confirmedAt: DateTime.formatIso(DateTime.nowUnsafe())
  }
}

export interface ReplyEnvelope {
  readonly account: string
  readonly originalThreadId: string
  readonly to: ReadonlyArray<string>
  readonly cc: ReadonlyArray<string>
  readonly subject: string
  readonly inReplyTo?: string
  readonly references?: string
}

const prepareReply = async (
  google: GoogleToolConnections,
  messageReference: string,
  replyAll: boolean,
  signal: AbortSignal
): Promise<ReplyEnvelope> => {
  const ref = parseMessageRef(messageReference)
  const res = await makeGoogleClient(google, "gmail")(
    urlWith(`${GMAIL_API}/messages/${encodeURIComponent(ref.id)}`, {
      format: "metadata",
      metadataHeaders: ["Reply-To", "From", "To", "Cc", "Subject", "Message-ID", "References"]
    }),
    ref.account,
    signal
  )
  const original = message(res.value)
  if (original.id !== ref.id)
    throw toolRefusal("Gmail returned a different message.", "Invalid Gmail response")
  return replyEnvelope(res.account.email, original, replyAll)
}

const replyEnvelope = (
  account: string,
  original: ReturnType<typeof message>,
  replyAll: boolean
): ReplyEnvelope => {
  const [from, replyTo, originalTo, originalCc] = ["From", "Reply-To", "To", "Cc"].map((name) =>
    mailboxAddresses(header(original.payload, name))
  )
  if (!from || !replyTo || !originalTo || !originalCc)
    throw toolRefusal(
      "The original email has a recipient header Arden cannot safely reconstruct.",
      "Cannot safely reply"
    )
  const own = account.toLowerCase()
  const replyCandidates = uniqueAddresses(replyTo.length > 0 ? replyTo : from, new Set([own]))
  const to =
    replyCandidates.length > 0 ? replyCandidates : uniqueAddresses(originalTo, new Set([own]))
  if (to.length === 0)
    throw toolRefusal("The original email has no valid reply address.", "Cannot reply")
  const cc = replyAll
    ? uniqueAddresses(
        [...originalTo, ...originalCc],
        new Set([own, ...to.map((r) => r.toLowerCase())])
      )
    : []
  if (to.length + cc.length > MAX_RECIPIENTS)
    throw toolRefusal("This reply has too many recipients.", "Too many recipients")
  const subject = header(original.payload, "Subject") ?? ""
  const rawMessageId = header(original.payload, "Message-ID")
  const originalMessageId =
    rawMessageId === undefined ? undefined : normalizeMessageId(rawMessageId)
  const rawReferences = header(original.payload, "References")
  const previousReferences =
    rawReferences === undefined ? undefined : normalizeReferences(rawReferences)
  if (
    (rawMessageId !== undefined && originalMessageId === null) ||
    (rawReferences !== undefined && previousReferences === null)
  )
    throw toolRefusal(
      "The original email has malformed reply headers Arden cannot safely preserve.",
      "Cannot safely reply"
    )
  const references = [previousReferences, originalMessageId].filter(Boolean).join(" ") || undefined
  return {
    account,
    originalThreadId: original.threadId,
    to,
    cc,
    subject: /^re:/iu.test(subject) ? subject : `Re: ${subject}`,
    ...(originalMessageId ? { inReplyTo: originalMessageId } : {}),
    ...(references === undefined ? {} : { references })
  }
}

const approvalReplyData = (
  input: { readonly message_ref: string; readonly reply_all: boolean },
  envelope: ReplyEnvelope
) =>
  ({
    kind: GMAIL_REPLY_CARD,
    message_ref: input.message_ref,
    reply_all: input.reply_all,
    account: envelope.account,
    original_thread_id: envelope.originalThreadId,
    to: [...envelope.to],
    cc: [...envelope.cc],
    subject: envelope.subject,
    ...(envelope.inReplyTo === undefined ? {} : { in_reply_to: envelope.inReplyTo }),
    ...(envelope.references === undefined ? {} : { references: envelope.references })
  }) as const

export const rememberReply = (
  observed: ServerRunContext["observations"],
  account: string,
  source: ReturnType<typeof message>
): void => {
  const ref = messageRef(account, source.id)
  const original = {
    id: source.id,
    threadId: source.threadId,
    payload: { headers: source.payload?.headers ?? [] }
  }
  observed.rememberReply(ref, (reply_all) =>
    approvalReplyData({ message_ref: ref, reply_all }, replyEnvelope(account, original, reply_all))
  )
}

export const resolveReplyTarget = async (
  google: GoogleToolConnections,
  drafts: MailStore["Service"] | undefined,
  ctx: ToolContext<ServerRunContext>,
  input: Proposal,
  reference: string
): Promise<ReplyEnvelope> => {
  const stored = await compositionReply(drafts, ctx, input)
  const all = input.reply_all ?? false
  if (stored !== undefined)
    return approvedReplyEnvelope({ message_ref: reference, reply_all: all }, stored)
  return prepareReply(google, reference, all, ctx.signal)
}

export const validateRecipients = (
  to: ReadonlyArray<string>,
  cc: ReadonlyArray<string>,
  toError = "Every To value must be a valid email address."
): { readonly to: ReadonlyArray<string>; readonly cc: ReadonlyArray<string> } => {
  if (to.some((address) => !validRecipient(address)))
    throw toolRefusal(toError, "Invalid recipient")
  if (cc.some((address) => !validRecipient(address)))
    throw toolRefusal("Every Cc value must be a valid email address.", "Invalid Cc recipient")
  const uniqueTo = uniqueAddresses(to, new Set())
  const uniqueCc = uniqueAddresses(cc, new Set(uniqueTo.map((address) => address.toLowerCase())))
  if (uniqueTo.length + uniqueCc.length > MAX_RECIPIENTS)
    throw toolRefusal("This email has too many recipients.", "Too many recipients")
  return { to: uniqueTo, cc: uniqueCc }
}

const mismatch = () =>
  toolRefusal(
    "The approved Gmail recipient envelope is missing or no longer matches this call.",
    "Approval mismatch"
  )

const approvedReplyEnvelope = (
  input: { readonly message_ref: string; readonly reply_all: boolean },
  data: unknown
): ReplyEnvelope => {
  const decoded = mailApprovalData(
    MailReplySchema,
    data,
    "The approved Gmail recipient envelope is missing or no longer matches this call."
  )
  if (
    decoded.message_ref !== input.message_ref ||
    decoded.reply_all !== input.reply_all ||
    decoded.to.length + decoded.cc.length > MAX_RECIPIENTS
  )
    throw mismatch()
  const inReplyTo =
    decoded.in_reply_to === undefined ? undefined : normalizeMessageId(decoded.in_reply_to)
  const references =
    decoded.references === undefined ? undefined : normalizeReferences(decoded.references)
  if (inReplyTo === null || references === null) throw mismatch()
  return {
    account: decoded.account,
    originalThreadId: decoded.original_thread_id,
    to: decoded.to,
    cc: decoded.cc,
    subject: decoded.subject,
    ...(inReplyTo === undefined ? {} : { inReplyTo }),
    ...(references === undefined ? {} : { references })
  }
}

export type SaveCardDraft = (request: {
  readonly draft: DraftMessage
  readonly linked?: GmailDraft | undefined
  readonly revalidateAction?: ServerRunContext["revalidateAction"]
  readonly toolName: string
  readonly toolCallId: string
  readonly signal: AbortSignal
  readonly effects: CallEffects
}) => Promise<ToolResultOutput>

export const localMessageId = (seed: string): string =>
  `arden-${sha256Base64Url(seed).slice(0, 32)}@local.arden`

const requireBody = (body: string): void => {
  const problem = bodyProblem({ body })
  if (problem !== undefined) throw toolRefusal(problem, "Empty email body")
}

export const mailWriteMeta = (
  display_name: string,
  approval_preview: string,
  fact: "send" | "reply" | "forward"
): ServerToolMetadataInput =>
  googleWriteMeta("gmail", display_name, approval_preview, {
    display: [{ fact: "mail", value: fact }],
    concurrency_group: "gmail_write",
    destructive: false
  })

const ReplyParametersSchema = Schema.Struct({
  draft_ref: localDraftRef,
  message_ref: strField(
    "Exact account-qualified message_ref returned by email_search or email_thread_read.",
    3,
    1_024
  ),
  body: strField("Plain-text reply body, from 1 to 200,000 characters.", 1, MAX_BODY_CHARS),
  attachments: EmailAttachmentsSchema,
  omit_attachments: OmitAttachmentsSchema,
  reply_all: defaultBool(
    "When true, also include the original To and Cc recipients, excluding the connected account and duplicates. Defaults to false."
  )
})

const prepareSend = (input: {
  readonly account_ref: string
  readonly recipient: string
  readonly cc?: ReadonlyArray<string>
  readonly subject: string
  readonly body: string
  readonly html: boolean
}) => {
  if (!validRecipient(input.account_ref))
    throw toolRefusal("Use the exact connected Gmail account email.", "Invalid Gmail account")
  if (/[\r\n]/u.test(input.subject))
    throw toolRefusal("Email subjects cannot contain line breaks.", "Invalid email subject")
  requireBody(input.body)
  const { to, cc } = validateRecipients(
    [input.recipient],
    input.cc ?? [],
    "A valid recipient email address is required."
  )
  return {
    account: input.account_ref,
    to,
    cc,
    subject: input.subject,
    body: input.body,
    html: input.html
  }
}

export const mailPrompt = async (req: {
  readonly files: SharedFileAccess
  readonly toolName: string
  readonly ctx: ToolContext<ServerRunContext>
  readonly refs?: ReadonlyArray<FileRef> | undefined
  readonly intent: JsonObject
  readonly preview: string
  readonly title: string
  readonly approve_label: string
  readonly account: string
  readonly to: ReadonlyArray<string>
  readonly cc: ReadonlyArray<string>
  readonly subject: string
  readonly body: { readonly label: string; readonly text: string }
  readonly editable?: ApprovalPresentationDraft["editable"] | undefined
  readonly extraData?: JsonObject | undefined
}): Promise<ReturnType<typeof approvalCard>> => {
  const card = await gmailFilesCard({
    services: req.files,
    ctx: req.ctx,
    refs: req.refs ?? [],
    key: `${req.toolName}:${req.ctx.toolCallId}`,
    intent: req.intent
  })
  return approvalCard({
    preview: req.preview,
    title: req.title,
    approve_label: req.approve_label,
    fields: [
      ["From", req.account],
      ...recipientPresentationFields("To", req.to),
      ...recipientPresentationFields("Cc", req.cc),
      ["Subject", req.subject || "(no subject)"]
    ],
    attachments: card.attachments,
    body: req.body,
    ...(req.editable === undefined ? {} : { editable: req.editable }),
    data: req.extraData === undefined ? card.data : { ...req.extraData, ...card.data }
  })
}

export const deliverMail = async (req: {
  readonly google: GoogleToolConnections
  readonly account: string
  readonly to: ReadonlyArray<string>
  readonly cc: ReadonlyArray<string>
  readonly subject: string
  readonly raw: string
  readonly linked?: GmailDraft | undefined
  readonly revalidateAction?: ServerRunContext["revalidateAction"]
  readonly threadId?: string
  readonly ctx: ToolContext<ServerRunContext>
  readonly effects: CallEffects
  readonly result: string
  readonly preview: string
  readonly extraData?: Record<string, unknown>
}): Promise<ToolResultOutput> => {
  const sent = await gmailSend({
    google: req.google,
    account: req.account,
    subject: req.subject,
    body: req.threadId === undefined ? { raw: req.raw } : { raw: req.raw, threadId: req.threadId },
    signal: req.ctx.signal,
    effects: req.effects,
    draft: req.linked,
    revalidateAction: req.revalidateAction ?? req.ctx.run.revalidateAction
  })
  return {
    result: req.result,
    preview: req.preview,
    data: {
      account_ref: req.account,
      recipient: req.to[0],
      message_ref: messageRef(req.account, sent.id),
      thread_ref: threadRef(req.account, sent.threadId),
      gmail_send_receipt: {
        kind: "gmail_send_v1",
        provider_message_id: sent.id,
        provider_thread_id: sent.threadId,
        recipient: req.to[0],
        confirmed_at: sent.confirmedAt
      },
      cc: req.cc,
      ...req.extraData
    }
  }
}

export const ccFieldSchema = (
  description: string
): Schema.optionalKey<Schema.$Array<Schema.String>> =>
  opt(strList(description, 3, 320, MAX_RECIPIENTS))

export const gmailSendTools = ({
  google,
  drafts,
  emails,
  saveDraft,
  files
}: {
  readonly google: GoogleToolConnections
  readonly emails: ReadonlyArray<string>
  readonly files: SharedFileAccess
  readonly drafts?: MailStore["Service"] | undefined
  readonly saveDraft: SaveCardDraft
}): ReadonlyArray<ServerTool> => {
  const resolveReply = async (
    input: typeof ReplyParametersSchema.Type,
    ctx: ToolContext<ServerRunContext>
  ) => {
    const approved = ctx.approval !== undefined && ctx.run.mailDispatchId !== ctx.toolCallId
    const envelope = approved
      ? approvedReplyEnvelope(input, ctx.approval?.data)
      : await resolveReplyTarget(google, drafts, ctx, input, input.message_ref)
    if (
      approved &&
      input.draft_ref !== undefined &&
      input.draft_ref !== "new" &&
      !sameJson(approvalReplyData(input, envelope), await compositionReply(drafts, ctx, input))
    )
      throw mismatch()
    const attachments = await mailFiles(
      files,
      "email_reply",
      ctx,
      jsonArguments(approvalReplyData(input, envelope)),
      input.attachments,
      input.omit_attachments
    )
    return { envelope, attachments }
  }
  const sendIntent = (e: ReturnType<typeof prepareSend>) =>
    jsonArguments({ account: e.account, to: e.to, cc: e.cc, html: e.html })

  return [
    defineServerTool({
      name: "email_send",
      summary: "Sends an email.",
      discovery: { group: "email" },
      description:
        "Use directly for a request to send a new email now. For an existing card, pass its draft_ref and current fields after reading it with email_compose. The user cannot edit an HTML email or save it as a draft from the approval card. Use email_reply for an existing conversation.",
      parameters: params({
        account_ref: requiredAccountRefSchema(
          "gmail",
          "Exact email address of the connected Gmail account that will send the message.",
          emails
        ),
        draft_ref: localDraftRef,
        recipient: strField("Single To email address. Put additional recipients in cc.", 3, 320),
        cc: ccFieldSchema(
          "Additional Cc email addresses. Duplicates are removed; To plus Cc may contain at most 50 recipients."
        ),
        subject: strField(
          "Subject line, up to 998 characters. May be empty; line breaks are rejected.",
          0,
          998
        ),
        body: strField(
          "Message body, from 1 to 200,000 characters. Plain text unless html is true.",
          1,
          MAX_BODY_CHARS
        ),
        attachments: EmailAttachmentsSchema,
        omit_attachments: OmitAttachmentsSchema,
        html: defaultBool(
          "Send body as text/html when true or text/plain when false. Defaults to false."
        )
      }),
      metadata: mailWriteMeta("Send Email", "Send this email.", "send"),
      approvalPrompt: async (input, ctx) => {
        const e = prepareSend(input)
        return mailPrompt({
          files,
          toolName: "email_send",
          ctx,
          refs: input.attachments,
          intent: sendIntent(e),
          extraData: await compositionStamp(drafts, ctx, input),
          preview: `Send email to ${e.to[0]}`,
          title: "Send this email?",
          approve_label: "Send",
          ...e,
          body: { label: e.html ? "HTML body" : "Message", text: e.body },
          editable: e.html ? undefined : sendEditable(input, e.account)
        })
      },
      approvalEdits: SEND_APPROVAL_EDITS,
      approvalDraft: async (input, ctx, effects) => {
        const e = prepareSend(input)
        if (e.html) throw toolRefusal("An HTML email cannot be saved as a draft here.", "No draft")
        const attachments = await mailFiles(
          files,
          "email_send",
          ctx,
          sendIntent(e),
          input.attachments,
          input.omit_attachments
        )
        await ctx.run.revalidateAction?.()
        return withComposition(drafts, ctx, input, "save", (linked, revalidateAction) =>
          saveDraft({
            linked,
            revalidateAction,
            draft: { ...e, attachments },
            toolName: "email_send",
            toolCallId: ctx.toolCallId,
            signal: ctx.signal,
            effects
          })
        )
      },
      execute: async (input, ctx, effects) => {
        const e = prepareSend(input)
        const attachments = await mailFiles(
          files,
          "email_send",
          ctx,
          sendIntent(e),
          input.attachments,
          input.omit_attachments
        )
        return withComposition(drafts, ctx, input, "send", async (linked, revalidateAction) =>
          deliverMail({
            google,
            linked,
            revalidateAction,
            ...e,
            raw: await rawMessage({
              signal: ctx.signal,
              attachments,
              sender: e.account,
              to: e.to,
              cc: e.cc,
              subject: e.subject,
              body: e.body,
              html: e.html,
              messageId: localMessageId(ctx.toolCallId)
            }),
            ctx,
            effects,
            result: `Email sent to ${e.to[0]}.`,
            preview: `Sent to ${e.to[0]}`
          })
        )
      }
    }),
    defineServerTool({
      name: "email_reply",
      summary: "Replies to an email.",
      discovery: { group: "email" },
      description:
        "Send a plain-text reply in the source message's existing Gmail thread, with optional reply-all recipient reconstruction. Use email_send for a new conversation.",
      parameters: Schema.toStandardSchemaV1(ReplyParametersSchema),
      metadata: mailWriteMeta("Reply to Email", "Send this Gmail reply.", "reply"),
      approvalPrompt: async (input, ctx) => {
        requireBody(input.body)
        const e = await resolveReplyTarget(google, drafts, ctx, input, input.message_ref)
        const replyData = approvalReplyData(input, e)
        return mailPrompt({
          files,
          toolName: "email_reply",
          ctx,
          refs: input.attachments,
          intent: jsonArguments(replyData),
          preview: input.reply_all ? "Reply to everyone" : `Reply to ${e.to[0]}`,
          title: input.reply_all ? "Reply to everyone?" : "Send this reply?",
          approve_label: "Send",
          account: e.account,
          to: e.to,
          cc: e.cc,
          subject: e.subject,
          body: { label: "Message", text: input.body },
          editable: replyEditable(input, e.account),
          extraData: { ...replyData, ...(await compositionStamp(drafts, ctx, input)) }
        })
      },
      approvalEdits: REPLY_APPROVAL_EDITS,
      approvalDraft: async (input, ctx, effects) => {
        const { envelope: e, attachments } = await resolveReply(input, ctx)
        await ctx.run.revalidateAction?.()
        return withComposition(drafts, ctx, input, "save", (linked, revalidateAction) =>
          saveDraft({
            linked,
            revalidateAction,
            toolName: "email_reply",
            toolCallId: ctx.toolCallId,
            signal: ctx.signal,
            effects,
            draft: {
              attachments,
              account: e.account,
              to: e.to,
              cc: e.cc,
              subject: e.subject,
              body: input.body,
              thread: {
                id: e.originalThreadId,
                ...(e.inReplyTo === undefined ? {} : { inReplyTo: e.inReplyTo }),
                ...(e.references === undefined ? {} : { references: e.references })
              }
            }
          })
        )
      },
      execute: async (input, ctx, effects) => {
        requireBody(input.body)
        const { envelope: e, attachments } = await resolveReply(input, ctx)
        const recipients = e.to.join(", ")
        return withComposition(drafts, ctx, input, "send", async (linked, revalidateAction) =>
          deliverMail({
            google,
            linked,
            revalidateAction,
            account: e.account,
            to: e.to,
            cc: e.cc,
            subject: e.subject,
            threadId: e.originalThreadId,
            raw: await rawMessage({
              signal: ctx.signal,
              attachments,
              sender: e.account,
              to: e.to,
              cc: e.cc,
              subject: e.subject,
              body: input.body,
              html: false,
              messageId: localMessageId(ctx.toolCallId),
              ...(e.inReplyTo === undefined ? {} : { inReplyTo: e.inReplyTo }),
              ...(e.references === undefined ? {} : { references: e.references })
            }),
            ctx,
            effects,
            result:
              e.cc.length === 0
                ? `Reply sent to ${recipients}.`
                : `Reply sent to ${recipients}, with Cc to ${e.cc.join(", ")}.`,
            preview: `Replied to ${countOf(e.to.length + e.cc.length, "recipient")}`,
            extraData: { recipients: e.to, reply_all: input.reply_all }
          })
        )
      }
    })
  ]
}
