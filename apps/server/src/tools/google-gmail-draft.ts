import type { ToolContext, ToolResultOutput } from "@arden-hq/loop"
import { EDITABLE_KIND } from "@arden-hq/protocol/chat"
import { gmailViewUrl } from "@arden-hq/protocol/google"
import { countOf, formatBytes } from "@arden-hq/std/count"
import { Option, Schema } from "effect"

import { artifactHandle } from "../artifacts/artifact-handle.js"
import type { CallEffects } from "../execution/tool-effect.js"
import type { ApprovalEditLine, ServerApprovalEdits } from "./approval-edits.js"
import { defineServerTool, type ServerTool } from "./define.js"
import {
  googleServiceAccount,
  optBool,
  optStr,
  requiredAccountRefDescription,
  strField,
  strList,
  type GoogleToolConnections
} from "./google-accounts.js"
import { attachmentBytes, readFullMessage } from "./google-gmail-attachment.js"
import {
  GMAIL_API,
  MAX_BODY_CHARS,
  MAX_EMAIL_ATTACHMENT_BYTES,
  attachmentParts,
  header,
  payloadText,
  rawForward,
  rawMessage,
  type MessageAttachment
} from "./google-gmail-mime.js"
import { parseMessageRef, threadRef } from "./google-gmail-refs.js"
import {
  EmailAttachmentsSchema,
  MAIL_EDIT_FIELD,
  MAX_RECIPIENTS,
  OmitAttachmentsSchema,
  ccFieldSchema,
  deliverMail,
  gmailFilesForExecution,
  localMessageId,
  mailApprovalData,
  mailEditLines,
  mailFiles,
  mailPrompt,
  mailWriteMeta,
  prepareReply,
  validateRecipients
} from "./google-gmail-send.js"
import { decodeGoogle, googleCall, googleWriteMeta, jsonInit, optS } from "./google-request.js"
import {
  defineGoogleTool,
  requireGoogleGrant,
  type GoogleGrantDescription
} from "./google-tool-grant.js"
import type { ServerRunContext } from "./run-context.js"
import { safeAttachmentName } from "./shared-file-sources.js"
import {
  FileRefSchema,
  PREPARED_FILE,
  type FileRef,
  type SharedFileAccess
} from "./shared-files.js"
import { toolRefusal } from "./tool-failure.js"
import { jsonArguments, opt, params } from "./tool-kit.js"

interface GmailDraftRequest {
  readonly account_ref?: string
  readonly to?: ReadonlyArray<string>
  readonly cc?: ReadonlyArray<string>
  readonly subject?: string
  readonly body: string
  readonly reply_to_message_ref?: string
  readonly reply_all?: boolean
  readonly attachments?: ReadonlyArray<FileRef>
}

export interface DraftMessage {
  readonly account: string
  readonly to: ReadonlyArray<string>
  readonly cc: ReadonlyArray<string>
  readonly subject: string
  readonly body: string
  readonly attachments?: ReadonlyArray<MessageAttachment>
  readonly thread?: {
    readonly id: string
    readonly inReplyTo?: string
    readonly references?: string
  }
}

const DRAFT_GRANT: GoogleGrantDescription = {
  grant: "gmail_drafts",
  what: "save Gmail drafts",
  note: "Approving asks Google to let Arden save drafts."
}

const decodeDraft = decodeGoogle(
  Schema.Struct({
    id: Schema.NonEmptyString,
    message: Schema.Struct({ id: Schema.NonEmptyString, threadId: Schema.NonEmptyString })
  }),
  { service: "gmail", label: "draft" }
)

const DraftEnvelopeSchema = Schema.Struct({
  account: Schema.NonEmptyString,
  to: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
  cc: Schema.Array(Schema.NonEmptyString),
  subject: Schema.String,
  body: Schema.String,
  thread: opt(Schema.Struct({ id: Schema.NonEmptyString, inReplyTo: optS, references: optS }))
})

const draftAccountRef = (request: GmailDraftRequest): string => {
  if (request.reply_to_message_ref !== undefined) {
    const account = parseMessageRef(request.reply_to_message_ref).account
    if (
      request.account_ref !== undefined &&
      request.account_ref.toLowerCase() !== account.toLowerCase()
    ) {
      throw toolRefusal(
        "account_ref must be the account in reply_to_message_ref.",
        "Account mismatch"
      )
    }
    return account
  }
  if (request.account_ref === undefined) {
    throw toolRefusal("A new draft needs account_ref.", "Choose a Gmail account")
  }
  return request.account_ref
}

const resolveDraft = async ({
  google,
  request,
  signal
}: {
  readonly google: GoogleToolConnections
  readonly request: GmailDraftRequest
  readonly signal: AbortSignal
}): Promise<DraftMessage> => {
  const account = googleServiceAccount({
    accounts: google.accounts(),
    accountRef: draftAccountRef(request),
    service: "gmail"
  })
  if (account === undefined)
    throw toolRefusal("Use the exact connected Gmail account email.", "Invalid Gmail account")
  if (request.subject !== undefined && /[\r\n]/u.test(request.subject))
    throw toolRefusal("Email subjects cannot contain line breaks.", "Invalid email subject")
  const reply =
    request.reply_to_message_ref === undefined
      ? undefined
      : await prepareReply(google, request.reply_to_message_ref, request.reply_all ?? false, signal)
  const { to, cc } = validateRecipients(
    request.to ?? reply?.to ?? [],
    request.cc ?? reply?.cc ?? []
  )
  if (to.length === 0)
    throw toolRefusal("A new draft needs at least one To address.", "Invalid recipient")
  return {
    account: account.email,
    to,
    cc,
    subject: request.subject ?? reply?.subject ?? "",
    body: request.body,
    ...(reply === undefined
      ? {}
      : {
          thread: {
            id: reply.originalThreadId,
            ...(reply.inReplyTo === undefined ? {} : { inReplyTo: reply.inReplyTo }),
            ...(reply.references === undefined ? {} : { references: reply.references })
          }
        })
  }
}

const createDraft = async ({
  google,
  draft,
  messageId,
  signal,
  effects
}: {
  readonly google: GoogleToolConnections
  readonly draft: DraftMessage
  readonly messageId: string
  readonly signal: AbortSignal
  readonly effects: CallEffects
}) => {
  const response = await googleCall({
    google,
    service: "gmail",
    url: `${GMAIL_API}/drafts`,
    init: jsonInit("POST", {
      message: {
        raw: rawMessage({
          sender: draft.account,
          to: draft.to,
          cc: draft.cc,
          subject: draft.subject,
          body: draft.body,
          html: false,
          messageId,
          attachments: draft.attachments ?? [],
          ...(draft.thread?.inReplyTo === undefined ? {} : { inReplyTo: draft.thread.inReplyTo }),
          ...(draft.thread?.references === undefined ? {} : { references: draft.thread.references })
        }),
        ...(draft.thread === undefined ? {} : { threadId: draft.thread.id })
      }
    }),
    accountRef: draft.account,
    signal,
    effects
  })
  const saved = decodeDraft(response.value)
  await effects.created({
    source: "gmail_draft",
    objectId: saved.id,
    title: draft.subject || "(no subject)",
    href: gmailViewUrl(draft.account, "drafts")
  })
  return {
    account: draft.account,
    draft_id: saved.id,
    thread_ref: threadRef(draft.account, saved.message.threadId)
  }
}

export const saveCardDraft = async ({
  google,
  draft,
  toolName,
  toolCallId,
  signal,
  effects
}: {
  readonly google: GoogleToolConnections
  readonly draft: DraftMessage
  readonly toolName: string
  readonly toolCallId: string
  readonly signal: AbortSignal
  readonly effects: CallEffects
}): Promise<ToolResultOutput> => {
  requireGoogleGrant({ google, need: DRAFT_GRANT, target: { accountRef: draft.account } })
  const saved = await createDraft({
    google,
    draft,
    messageId: localMessageId(toolCallId),
    signal,
    effects
  })
  return {
    result: `The user chose Save as draft on the approval card: the email was saved as a Gmail draft in ${saved.account} (draft id ${saved.draft_id}) and was not sent. Do not send it and do not call ${toolName} for it again unless the user asks; it waits in their Drafts.`,
    preview: `Saved as a draft in ${saved.account}`,
    data: { account_ref: saved.account, thread_ref: saved.thread_ref, gmail_draft: saved }
  }
}

export const gmailDraftTool = ({
  google,
  emails,
  files
}: {
  readonly google: GoogleToolConnections
  readonly emails: ReadonlyArray<string>
  readonly files: SharedFileAccess
}): ServerTool =>
  defineGoogleTool({
    google,
    grant: { ...DRAFT_GRANT, target: (input) => ({ accountRef: draftAccountRef(input) }) },
    name: "email_draft",
    summary: "Saves an email as a Gmail draft, without sending it.",
    discovery: { group: "email" },
    description:
      "Save a plain-text email as a draft in the user's Gmail Drafts; it is never sent. Pass reply_to_message_ref to draft a reply in that thread. Use email_send or email_reply to send.",
    parameters: params({
      account_ref: optStr(
        requiredAccountRefDescription(
          "gmail",
          "Exact email address of the connected Gmail account that keeps the draft. Required for a new draft; a reply takes the account from reply_to_message_ref.",
          emails
        ),
        1,
        320
      ),
      to: opt(
        strList(
          "To email addresses. Required for a new draft; a reply defaults to the people it answers.",
          3,
          320,
          MAX_RECIPIENTS
        )
      ),
      cc: opt(
        strList(
          "Cc email addresses. A reply-all defaults to the original To and Cc. To plus Cc may contain at most 50 recipients.",
          3,
          320,
          MAX_RECIPIENTS
        )
      ),
      subject: optStr(
        "Subject line, up to 998 characters, no line breaks. A reply defaults to Re: and the original subject.",
        0,
        998
      ),
      body: strField("Plain-text draft body, from 1 to 200,000 characters.", 1, MAX_BODY_CHARS),
      reply_to_message_ref: optStr(
        "Exact account-qualified message_ref returned by email_search or email_thread_read. The draft is a reply in that message's thread.",
        3,
        1_024
      ),
      attachments: EmailAttachmentsSchema,
      reply_all: optBool(
        "With reply_to_message_ref: also address the original To and Cc, excluding the connected account. Defaults to false."
      )
    }),
    metadata: googleWriteMeta("gmail", "Save Email Draft", "Save this Gmail draft.", {
      display: [{ fact: "mail", value: "draft" }],
      concurrency_group: "gmail_write",
      destructive: false,
      scopes: ["prep"],
      unattended_scope: "prep"
    }),
    approvalPrompt: async (input, ctx) => {
      const draft = await resolveDraft({ google, request: input, signal: ctx.signal })
      return mailPrompt({
        files,
        toolName: "email_draft",
        ctx,
        refs: input.attachments,
        intent: jsonArguments(input),
        preview: `Save a draft to ${draft.to[0] ?? ""}`,
        title: "Save this draft?",
        approve_label: "Save draft",
        account: draft.account,
        to: draft.to,
        cc: draft.cc,
        subject: draft.subject,
        body: { label: "Message", text: draft.body },
        extraData: {
          draft_envelope: jsonArguments(draft),
          draft_request: jsonArguments(input)
        }
      })
    },
    execute: async (input, ctx, effects) => {
      const draft =
        ctx.approval?.data?.draft_envelope === undefined
          ? await resolveDraft({ google, request: input, signal: ctx.signal })
          : (() => {
              const decoded = Option.getOrUndefined(
                Schema.decodeUnknownOption(DraftEnvelopeSchema)(ctx.approval.data.draft_envelope)
              )
              if (
                decoded === undefined ||
                JSON.stringify(ctx.approval.data.draft_request) !==
                  JSON.stringify(jsonArguments(input))
              ) {
                throw toolRefusal(
                  "The approved draft no longer matches this call. Nothing was saved. Ask again with the current draft.",
                  "Approval mismatch"
                )
              }
              return decoded
            })()
      const attachments = await gmailFilesForExecution({
        services: files,
        ctx,
        refs: input.attachments ?? [],
        key: `email_draft:${ctx.toolCallId}`,
        intent: jsonArguments(input)
      })
      const saved = await createDraft({
        google,
        draft: { ...draft, attachments },
        messageId: localMessageId(ctx.toolCallId),
        signal: ctx.signal,
        effects
      })
      return {
        result: `Draft saved in ${saved.account}'s Gmail Drafts. It was not sent.`,
        preview: "Saved a draft",
        data: {
          account_ref: saved.account,
          draft_id: saved.draft_id,
          thread_ref: saved.thread_ref
        }
      }
    }
  })

const EMPTY_NOTE = "(No note. The original message is forwarded below.)"

const ForwardOriginalSchema = Schema.Struct({
  forward_original: Schema.Struct({
    account: Schema.NonEmptyString,
    id: Schema.NonEmptyString,
    subject: Schema.String,
    from: Schema.String,
    to: Schema.String,
    date: Schema.String,
    text: Schema.String
  }),
  forward_refs: Schema.Array(FileRefSchema)
})

const FORWARD_APPROVAL_EDITS: ServerApprovalEdits<{
  readonly note?: string
  readonly omit_attachments?: ReadonlyArray<number>
}> = {
  fields: ["note", "omit_attachments"],
  describe: (requested, edited): ReadonlyArray<ApprovalEditLine> =>
    mailEditLines(
      { ...requested, body: requested.note ?? "" },
      { ...edited, body: edited.note ?? "" }
    ).map((line) =>
      line.field === MAIL_EDIT_FIELD.body ? { ...line, field: "note", label: "Note" } : line
    )
}

const forwardSubject = (subject: string): string =>
  /^fwd?:/iu.test(subject) ? subject : `Fwd: ${subject}`

export const gmailForwardTool = ({
  google,
  emails,
  files
}: {
  readonly google: GoogleToolConnections
  readonly emails: ReadonlyArray<string>
  readonly files: SharedFileAccess
}): ServerTool => {
  const tooLarge = () =>
    toolRefusal(
      `The attachments are larger than ${formatBytes(MAX_EMAIL_ATTACHMENT_BYTES)}, too much for one forward.`,
      "Attachments too large"
    )
  const freezeOriginal = async (messageReference: string, ctx: ToolContext<ServerRunContext>) => {
    const read = await readFullMessage({
      google,
      messageReference,
      signal: ctx.signal
    })
    const { payload } = read.message
    const parts = attachmentParts(payload)
    if (parts.reduce((size, part) => size + (part.size ?? 0), 0) > MAX_EMAIL_ATTACHMENT_BYTES)
      throw tooLarge()
    const refs: Array<FileRef> = []
    let downloaded = 0
    for (const part of parts) {
      const bytes = await attachmentBytes({
        google,
        account: read.account,
        messageId: read.id,
        part,
        signal: ctx.signal
      })
      downloaded += bytes.byteLength
      if (downloaded > MAX_EMAIL_ATTACHMENT_BYTES) throw tooLarge()
      const saved = await files.publish({
        ctx,
        key: `email_forward:${ctx.toolCallId}:${part.index}`,
        name: safeAttachmentName(part.filename, `attachment-${part.index}`),
        bytes,
        mediaType: part.mimeType
      })
      if (saved.kind !== PREPARED_FILE.snapshot)
        throw toolRefusal(
          "The forwarded attachment could not be saved safely.",
          "Attachment unavailable"
        )
      refs.push({
        artifact_ref: artifactHandle({ filename: saved.name, ref: saved.artifact_ref })
      })
    }
    const hdr = (name: string) => header(payload, name) ?? ""
    return {
      original: {
        account: read.account,
        id: read.id,
        subject: hdr("Subject"),
        from: hdr("From"),
        to: hdr("To"),
        date: hdr("Date"),
        text: payloadText(payload).text
      },
      refs
    }
  }
  const prepareCall = async (
    input: {
      readonly message_ref: string
      readonly to: ReadonlyArray<string>
      readonly cc?: ReadonlyArray<string>
    },
    ctx: ToolContext<ServerRunContext>,
    load: boolean
  ) => {
    const { to, cc } = validateRecipients(input.to, input.cc ?? [])
    const { original, refs } =
      load || ctx.approval === undefined
        ? await freezeOriginal(input.message_ref, ctx)
        : (() => {
            const d = mailApprovalData(
              ForwardOriginalSchema,
              ctx.approval.data,
              "The approved forward is missing its saved message and files. Nothing was sent. Ask again with the current email."
            )
            return { original: d.forward_original, refs: d.forward_refs }
          })()
    const subject = forwardSubject(original.subject)
    return {
      to,
      cc,
      original,
      refs,
      subject,
      intent: jsonArguments({
        message_ref: input.message_ref,
        account: original.account,
        to,
        cc,
        subject
      })
    }
  }
  return defineServerTool({
    name: "email_forward",
    summary: "Forwards an email with its attachments.",
    discovery: { group: "email" },
    description:
      "Forward one Gmail message, with its attachments, to new recipients and an optional note. Use email_reply to answer the sender.",
    parameters: params({
      message_ref: strField(
        requiredAccountRefDescription(
          "gmail",
          "Exact account-qualified message_ref returned by email_search or email_thread_read. The forward is sent from this message's account.",
          emails
        ),
        3,
        1_024
      ),
      to: strList(
        "To email addresses of the people the message goes to.",
        3,
        320,
        MAX_RECIPIENTS,
        1
      ),
      cc: ccFieldSchema("Cc email addresses. To plus Cc may contain at most 50 people."),
      omit_attachments: OmitAttachmentsSchema,
      note: optStr("Optional plain-text note above the forwarded message.", 0, MAX_BODY_CHARS)
    }),
    metadata: mailWriteMeta("Forward Email", "Forward this email.", "forward"),
    approvalPrompt: async (input, ctx) => {
      const { to, cc, original, refs, subject, intent } = await prepareCall(input, ctx, true)
      return mailPrompt({
        files,
        toolName: "email_forward",
        ctx,
        refs,
        intent,
        preview: `Forward email to ${to[0]}`,
        title: "Forward this email?",
        approve_label: "Forward",
        account: original.account,
        to,
        cc,
        subject,
        body: { label: "Message", text: input.note?.trim() ? input.note : EMPTY_NOTE },
        editable: {
          kind: EDITABLE_KIND.arguments,
          fields: ["note", "omit_attachments"],
          arguments: jsonArguments(input)
        },
        extraData: { forward_original: original, forward_refs: refs }
      })
    },
    approvalEdits: FORWARD_APPROVAL_EDITS,
    execute: async (input, ctx, effects) => {
      const { to, cc, original, refs, subject, intent } = await prepareCall(input, ctx, false)
      const attachments = await mailFiles(
        files,
        "email_forward",
        ctx,
        intent,
        refs,
        input.omit_attachments
      )
      return deliverMail({
        google,
        account: original.account,
        to,
        cc,
        subject,
        raw: rawForward({
          sender: original.account,
          to,
          cc,
          subject,
          note: input.note ?? "",
          original,
          attachments,
          messageId: localMessageId(ctx.toolCallId)
        }),
        ctx,
        effects,
        result: `Forwarded to ${to.join(", ")}${attachments.length === 0 ? "" : ` with ${countOf(attachments.length, "attachment")}`}.`,
        preview: `Forwarded to ${to[0]}`,
        extraData: { recipients: to }
      })
    }
  })
}
