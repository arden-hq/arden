import { ccRecipients } from "@arden-hq/protocol/sessions/mail"
import { Effect, Schema } from "effect"
import { MailStore, type Composition } from "../persistence/mail/store.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { observedKey } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  approvalPresentation,
  optDesc,
  optStr,
  runTool,
  strList,
  writeToolMeta
} from "./tool-kit.js"

const ComposeEmailParameters = Schema.Struct({
  draft_ref: optStr(
    "Local draft reference returned by email_compose. Omit to start a new card.",
    6,
    48
  ),
  reply_to_message_ref: optStr(
    "For a reply, first read the original with email_read or email_thread_read. Give its message_ref and body only. Arden keeps the thread, account, subject and recipients.",
    3,
    1024
  ),
  reply_all: optDesc(Schema.Boolean, "Address everyone on that thread when explicitly requested."),
  account_ref: optStr(
    "Sending account email address, if known. Omit to let the user choose.",
    0,
    320
  ),
  to: optStr("One recipient email address, if known. Leave blank when unknown.", 0, 320),
  cc: optDesc(
    strList("Additional recipients, one email address per entry.", 3, 320, 49),
    "Optional Cc addresses. Use an empty list to clear them."
  ),
  subject: optStr("A single line of up to 998 characters.", 0, 998),
  body: optStr(
    "Plain-text email, up to 200,000 characters. Required on a new card. Use an empty string for a blank card.",
    0,
    200_000
  )
})

const readsDraft = (input: typeof ComposeEmailParameters.Type) =>
  input.draft_ref !== undefined &&
  input.body === undefined &&
  input.subject === undefined &&
  input.account_ref === undefined &&
  input.to === undefined &&
  input.cc === undefined

const draftQuestion = (input: typeof ComposeEmailParameters.Type) => {
  if (input.draft_ref === undefined) return "Draft an email in this chat?"
  return readsDraft(input) ? "Read this email draft?" : "Edit this email draft?"
}

export const emailComposeTool = (store: MailStore["Service"]): ServerTool =>
  defineServerTool({
    name: "email_compose",
    summary: "Writes an editable email in this chat without contacting Gmail.",
    discovery: { group: "email" },
    description:
      "Draft or revise a local email card, even without Gmail or a recipient. Never sends or saves to Gmail. Read with draft_ref alone before revising. Then pass draft_ref and only the changed fields. If delegated, return the reference to the parent. Keep the email text in the card.",
    parameters: Schema.toStandardSchemaV1(ComposeEmailParameters),
    metadata: writeToolMeta({
      display_name: "Compose Email",
      effect: "run_record",
      source: "_mail",
      code_mode: false,
      concurrency_group: "sessions",
      destructive: false,
      draft: true,
      scopes: ["prep", "read_only"],
      permissions: ["session"]
    }),
    approvalPrompt: (input) => ({
      presentation: approvalPresentation({
        title: draftQuestion(input),
        fields: [
          ["To", input.to || undefined],
          ["Subject", input.subject || undefined]
        ]
      })
    }),
    execute: async (input, ctx, effects) => {
      const { sessionId, runId, observations } = ctx.run
      const target = input.reply_to_message_ref
      if (input.draft_ref !== undefined && (target !== undefined || input.reply_all !== undefined))
        throw toolRefusal(
          "A card keeps its original thread. To revise it, give its draft_ref and updated body.",
          "Check the thread"
        )
      if (target === undefined && input.reply_all === true)
        throw toolRefusal("Choose a message before drafting a reply.", "No thread selected")
      const read = readsDraft(input)
      const content = (draft?: Composition) => ({
        to: input.to ?? draft?.content.to ?? "",
        cc: input.cc?.join(", ") ?? draft?.content.cc ?? "",
        account: input.account_ref ?? draft?.content.account ?? "",
        subject: input.subject ?? draft?.content.subject ?? "",
        body: input.body ?? draft?.content.body ?? ""
      })
      const compose = async (): Promise<Composition> => {
        if (input.draft_ref === undefined) {
          if (input.body === undefined)
            throw toolRefusal("Write an email body for the new draft.", "Missing email")
          const reply =
            target === undefined ? null : observations.replyTo(target, input.reply_all ?? false)
          if (reply === undefined)
            throw toolRefusal(
              "Read this message with email_read or email_thread_read before drafting a reply.",
              "Read the message first"
            )
          if (
            reply !== null &&
            (input.to !== undefined ||
              input.cc !== undefined ||
              input.subject !== undefined ||
              input.account_ref !== undefined)
          )
            throw toolRefusal(
              "For a reply, supply only reply_to_message_ref, reply_all and body. Arden keeps the thread's recipients and subject.",
              "Use the original thread"
            )
          const initial =
            reply === null
              ? content()
              : {
                  account: reply.account,
                  to: reply.to.join(", "),
                  cc: reply.cc.join(", "),
                  subject: reply.subject,
                  body: input.body
                }
          return applyTool(
            effects,
            store.create({ sessionId, runId, toolCallId: ctx.toolCallId, content: initial, reply }),
            ctx.signal,
            "Could not compose email"
          )
        }
        const draft = await runTool(
          store.get(sessionId, input.draft_ref),
          ctx.signal,
          "Could not read draft"
        )
        if (read) {
          effects.unchanged()
          return draft
        }
        if (observations.observed(observedKey.mail(draft.ref)) !== String(draft.revision))
          throw toolRefusal(
            "Read this card with draft_ref alone before revising it. Preserve the user's edits.",
            "Read the latest email"
          )
        return applyTool(
          effects,
          store.change(sessionId, {
            ref: draft.ref,
            revision: draft.revision,
            action: "edit",
            content: content(draft)
          }),
          ctx.signal,
          "Could not edit draft"
        )
      }
      const draft = await compose()
      observations.observe(observedKey.mail(draft.ref), String(draft.revision))
      const data = {
        draft_ref: draft.ref,
        state: draft.state,
        ...(draft.reply === null
          ? {}
          : { reply_to_message_ref: draft.reply.message_ref, reply_all: draft.reply.reply_all }),
        ...(read
          ? {
              body: draft.content.body,
              subject: draft.content.subject,
              to: draft.content.to,
              account_ref: draft.content.account,
              cc: [...ccRecipients(draft.content.cc)]
            }
          : {})
      }
      if (read) return { result: JSON.stringify(data), preview: "Read the email card", data }
      return {
        result: `Editable email card ${draft.ref} in this chat. No Gmail action taken. Keep the text in the card. To act on it later, read it with draft_ref alone and pass its draft_ref and current fields to the requested tool.`,
        preview: "Wrote an email draft",
        data,
        host: appliedReceipt(ctx, {
          kind: "target",
          resourceRef: draft.ref,
          domain: "resource",
          title: draft.content.subject || "Email draft"
        })
      }
    }
  })

export const composeTools = Effect.gen(function* () {
  return [emailComposeTool(yield* MailStore)]
})
