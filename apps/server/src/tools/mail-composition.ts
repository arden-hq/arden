import {
  PauseRequested,
  ToolExecutionError,
  type ToolContext,
  type ToolResultOutput
} from "@arden-hq/loop"
import type { JsonObject } from "@arden-hq/loop"
import { GmailSendReceiptSchema } from "@arden-hq/protocol/effect/chat"
import { ccRecipients } from "@arden-hq/protocol/sessions/mail"
import { sameJson } from "@arden-hq/std/json"
import { Effect, Option, Schema } from "effect"
import {
  GmailDraftSchema,
  type Composition,
  type GmailDraft,
  type MailOutcome,
  type MailStore
} from "../persistence/mail/store.js"
import { isConnectionRequiredData } from "../connections/recovery.js"
import { TOOL_OUTCOME_UNCERTAIN } from "../persistence/tools/store.js"
import { linkedDraft } from "./google-gmail-write.js"
import { observedKey, type ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import { optStr, runTool } from "./tool-kit.js"

export const localDraftRef = optStr(
  "An existing email card's draft_ref. Read it with email_compose and pass its exact current fields. If other cards are open, use 'new' only for a distinct new message.",
  3,
  48
)

export const unconfirmed: MailOutcome = {
  state: "uncertain",
  problem: "Gmail didn't confirm the result. Check Sent and Drafts before trying again."
}

export const cardFailure = (cause: unknown): unknown =>
  cause instanceof PauseRequested && isConnectionRequiredData(cause.data)
    ? toolRefusal(
        "Reconnect Gmail in Settings, then review this draft again.",
        "Reconnect Gmail in Settings"
      )
    : cause

export const confirmedMail = (
  draft: Composition,
  data: Readonly<Record<string, unknown>> | null | undefined
): MailOutcome => {
  if (data?.["account_ref"] !== draft.content.account) return unconfirmed
  if (draft.state === "sending") {
    const receipt = Schema.decodeUnknownOption(GmailSendReceiptSchema)(data["gmail_send_receipt"])
    const reply = draft.reply
    if (
      Option.isNone(receipt) ||
      receipt.value.recipient !== (reply?.to[0] ?? draft.content.to.trim()) ||
      (reply !== null && !sameJson(data["recipients"], reply.to))
    )
      return unconfirmed
    return { state: "sent" }
  }
  const gmail = Schema.decodeUnknownOption(GmailDraftSchema)(data["gmail_draft"])
  if (Option.isNone(gmail) || gmail.value.account !== draft.content.account) return unconfirmed
  return { state: "saved", gmail: gmail.value }
}

export interface Proposal {
  readonly draft_ref?: string
  readonly account_ref?: string
  readonly recipient?: string
  readonly to?: readonly string[]
  readonly cc?: readonly string[]
  readonly subject?: string
  readonly body: string
  readonly html?: boolean
  readonly attachments?: readonly unknown[]
  readonly reply_to_message_ref?: string
  readonly message_ref?: string
  readonly reply_all?: boolean
}

type Source = MailStore["Service"] | undefined
type Context = ToolContext<ServerRunContext>
const review = () =>
  toolRefusal(
    "Read the latest card with email_compose and draft_ref. Use that exact version or update the card first. Never retry without its reference.",
    "Review the latest email"
  )

const selected = async (store: Source, ctx: Context, input: Proposal) => {
  if (input.draft_ref === "new") return undefined
  if (input.draft_ref !== undefined) return input.draft_ref
  if (!store || ctx.run.mailDispatchId === ctx.toolCallId) return undefined
  const target = input.reply_to_message_ref ?? input.message_ref
  const visible = await runTool(
    store.list(ctx.run.sessionId),
    ctx.signal,
    "Could not check open email cards"
  )
  const cards =
    target === undefined ? visible : visible.filter((card) => card.reply?.message_ref === target)
  if (cards.length > 0) {
    const refs = cards
      .slice(0, 6)
      .map((card) => card.ref)
      .join(", ")
    throw toolRefusal(
      `There are open email cards (${refs}). Read the intended card with email_compose and its draft_ref alone, then use that draft_ref and the current fields. Only for a separate new message, set draft_ref to 'new'.`,
      "Choose the email to use"
    )
  }
  return undefined
}

const current = async (store: Source, ctx: Context, input: Proposal, ref: string) => {
  if (!store) throw review()
  const { sessionId, observations } = ctx.run
  const card = await runTool(
    store.get(sessionId, ref),
    ctx.signal,
    "Could not read the email draft"
  )
  const stamp = ctx.approval?.data?.local_mail
  const read =
    stamp === undefined
      ? observations.observed(observedKey.mail(ref)) === String(card.revision)
      : sameJson(stamp, { ref, revision: card.revision })
  const requested = ctx.approval?.edited?.requested
  const subject = requested === undefined ? input.subject : requested.subject
  const body = requested === undefined ? input.body : requested.body
  const { content, reply } = card
  if (
    !read ||
    card.state !== "draft" ||
    input.html ||
    input.attachments?.length ||
    body !== content.body
  )
    throw review()
  const target = input.reply_to_message_ref ?? input.message_ref
  if (reply !== null) {
    if (
      target !== reply.message_ref ||
      (input.reply_all ?? false) !== reply.reply_all ||
      (input.account_ref !== undefined && input.account_ref !== reply.account) ||
      (subject !== undefined && subject !== reply.subject) ||
      !sameJson(input.to ?? reply.to, reply.to) ||
      !sameJson(input.cc ?? reply.cc, reply.cc)
    )
      throw review()
  } else if (
    target !== undefined ||
    !input.account_ref ||
    (content.account !== "" && content.account !== input.account_ref) ||
    !sameJson([content.to.trim()], input.to ?? [input.recipient]) ||
    !sameJson(ccRecipients(content.cc), input.cc ?? []) ||
    (subject ?? "") !== content.subject
  )
    throw review()
  return card
}

export const compositionReply = async (
  store: Source,
  ctx: Context,
  input: Proposal
): Promise<unknown> => {
  if (ctx.run.mailDispatchId === ctx.toolCallId) return ctx.approval?.data?.local_reply
  if (input.draft_ref === undefined || input.draft_ref === "new") return undefined
  const card = await current(store, ctx, input, input.draft_ref)
  if (!card.reply) throw review()
  return card.reply
}

export const compositionStamp = async (
  store: Source,
  ctx: Context,
  input: Proposal
): Promise<JsonObject> => {
  const selection = await selected(store, ctx, input)
  if (selection === undefined) return {}
  const { ref, revision } = await current(store, ctx, input, selection)
  return { local_mail: { ref, revision } }
}

export const withComposition = async (
  store: Source,
  ctx: Context,
  input: Proposal,
  action: "send" | "save",
  dispatch: (
    linked: GmailDraft | undefined,
    revalidate: ServerRunContext["revalidateAction"]
  ) => Promise<ToolResultOutput>
): Promise<ToolResultOutput> => {
  const selection = await selected(store, ctx, input)
  if (selection === undefined)
    return dispatch(linkedDraft(ctx.approval?.data?.linked_draft), ctx.run.revalidateAction)
  if (!store) throw review()
  const card = await current(store, ctx, input, selection)
  const account = card.reply?.account ?? input.account_ref
  if (!account) throw review()
  const revalidate = async () => {
    await ctx.run.revalidateAction?.()
    const access = ctx.run.mailAccess
    if (!access) throw review()
    const allowed = await Effect.runPromise(access(card, ctx.run))
    const required = allowed.approval[action]
    const approved =
      ctx.approval?.approved === true && (!ctx.approval.reviewer || required === "helper")
    if (
      !allowed.actions.includes(action) ||
      !allowed.accounts.includes(account) ||
      (required !== undefined && !approved)
    )
      throw toolRefusal(
        "The original email card doesn't allow this action. Review it in its chat.",
        "Check email permissions"
      )
  }
  await revalidate()
  const claimed = await runTool(
    store.change(ctx.run.sessionId, {
      ref: card.ref,
      revision: card.revision,
      action,
      content: {
        ...card.content,
        account,
        body: input.body,
        subject: card.reply?.subject ?? input.subject ?? ""
      }
    }),
    ctx.signal,
    "The email draft changed. Review the latest version."
  )
  const finish = async (outcome: MailOutcome) => {
    const finished = await Effect.runPromise(Effect.result(store.finish(claimed, outcome)))
    if (finished._tag === "Failure") throw new PauseRequested(TOOL_OUTCOME_UNCERTAIN)
  }
  let started = false
  const beforeWrite = async () => {
    await revalidate()
    ctx.signal.throwIfAborted()
    started = true
  }
  let result: ToolResultOutput
  try {
    result = await dispatch(claimed.gmail ?? undefined, beforeWrite)
  } catch (cause) {
    const error = cardFailure(cause)
    if (error instanceof ToolExecutionError)
      await finish({
        state: "failed",
        problem: error.preview || "Gmail could not complete this action."
      })
    else if (started) await finish(unconfirmed)
    else
      await finish({
        state: "failed",
        problem: "Stopped before saving or sending. Your edits are here."
      })
    throw error
  }
  const outcome = confirmedMail(claimed, result.data)
  await finish(outcome)
  if (outcome.state === "uncertain") throw new PauseRequested(TOOL_OUTCOME_UNCERTAIN)
  return { ...result, data: { ...result.data, draft_ref: card.ref } }
}
