import { sameJson } from "@arden-hq/std/json"
import type { ToolResult } from "@arden-hq/loop"
import { cardFailure, confirmedMail, unconfirmed } from "../tools/mail-composition.js"
import { gmailViewUrl } from "@arden-hq/protocol/google"
import {
  ccRecipients,
  mailAddressProblem,
  type MailCard,
  type MailChange
} from "@arden-hq/protocol/sessions/mail"
import { Effect } from "effect"
import {
  MailStore,
  mailOperation,
  MailStoreError,
  type Composition,
  type MailOutcome
} from "../persistence/mail/store.js"
import { ToolHistoryQueries } from "../persistence/tools/history-queries.js"
import { readMutationReceipt } from "../persistence/tools/mutation-receipt.js"
import { NESTING } from "../persistence/tools/tool-roles.js"
import type { MailAccess } from "../tools/mail-access.js"
import { ServerToolRegistry } from "../tools/registry.js"
import { ChatMessage } from "./message.js"
import type { ServerToolRun } from "./runner-contract.js"

const kindOf = ({ reply }: Composition): MailCard["kind"] => {
  if (!reply) return "message"
  return reply.reply_all ? "reply_all" : "reply"
}

const present = (draft: Composition, access: MailAccess): MailCard => ({
  ref: draft.ref,
  kind: kindOf(draft),
  revision: draft.revision,
  content: draft.content,
  state: draft.state,
  gmail:
    draft.gmail === null
      ? { kind: "local" }
      : {
          kind: "saved",
          href: gmailViewUrl(draft.gmail.account, "drafts"),
          current: draft.revision === draft.savedRevision
        },
  problem: draft.problem === null ? { kind: "none" } : { kind: "problem", text: draft.problem },
  accounts: access.accounts,
  actions: draft.state === "draft" ? access.actions : []
})

const outcomeOf = (draft: Composition, result: ToolResult): MailOutcome => {
  if (result.is_error === true) {
    const receipt = readMutationReceipt(result.host)
    if (receipt?.outcome === "unconfirmed" || receipt?.outcome === "applied") return unconfirmed
    return { state: "failed", problem: result.preview || "Gmail couldn't complete this action." }
  }
  return confirmedMail(draft, result.data)
}

const rejected = (message: string) =>
  new MailStoreError({ operation: "change", reason: "conflict", message })

const argumentsFor = ({ content, reply }: Composition, send: boolean) => {
  if (reply !== null)
    return {
      ...(send
        ? { message_ref: reply.message_ref }
        : { reply_to_message_ref: reply.message_ref, account_ref: reply.account }),
      reply_all: reply.reply_all,
      body: content.body
    }
  const to = content.to.trim()
  return {
    account_ref: content.account,
    subject: content.subject,
    body: content.body,
    ...(send ? { recipient: to, html: false } : { to: [to] }),
    ...(content.cc.trim() === "" ? {} : { cc: ccRecipients(content.cc) })
  }
}

export const mailCards = Effect.gen(function* () {
  const drafts = yield* MailStore
  const message = yield* ChatMessage
  const registry = yield* ServerToolRegistry
  const history = yield* ToolHistoryQueries

  const accessFor = registry.mailAccess

  const dispatch = Effect.fn("MailCards.dispatch")(function* (
    run: ServerToolRun,
    draft: Composition
  ) {
    const toolCallId = draft.dispatchId
    if (toolCallId === null) return yield* rejected("The request to Gmail was replaced.")
    const toolset = yield* registry.runToolset({ ...run, mailDispatchId: toolCallId })
    const send = draft.state === "sending"
    const name = mailOperation(send ? "send" : "save", draft.reply)
    const args = argumentsFor(draft, send)
    const outcome = yield* Effect.tryPromise(() =>
      run.executeDetachedTool(
        {
          toolCallId,
          name,
          args,
          changesState: true,
          plan: { kind: "call", toolCallId: draft.toolCallId, nesting: { kind: NESTING.approved } }
        },
        async (context) => {
          try {
            return await toolset.execute({
              toolCallId,
              name,
              args,
              approval: {
                approved: true,
                feedback: null,
                data: {
                  ...(draft.gmail === null ? {} : { linked_draft: { ...draft.gmail } }),
                  ...(draft.reply === null ? {} : { local_reply: { ...draft.reply } })
                }
              },
              ...(context === undefined ? {} : { beforeExecute: context.admit })
            })
          } catch (cause) {
            throw cardFailure(cause)
          }
        }
      )
    ).pipe(
      Effect.map((result) => outcomeOf(draft, result)),
      Effect.catch(() => Effect.succeed(unconfirmed))
    )
    return yield* drafts.finish(draft, outcome)
  })

  const recover = Effect.gen(function* () {
    for (const draft of yield* drafts.interrupted()) {
      const id = draft.dispatchId
      if (id === null) continue
      const prior = yield* history.historyResultMetadata({
        sessionId: draft.sessionId,
        toolCallIds: [id]
      })
      const result = prior.get(id)
      const outcome =
        result === undefined || result.isError
          ? unconfirmed
          : outcomeOf(draft, {
              content: "",
              preview: "",
              is_error: result.isError,
              data: result.data ?? null
            })
      yield* drafts.finish(draft, outcome)
    }
  })

  const list = Effect.fn("MailCards.list")(function* (sessionId: string) {
    const records = yield* drafts.list(sessionId)
    const byRun = new Map<string, MailAccess>()
    const cards: MailCard[] = []
    for (const record of records) {
      const key = JSON.stringify([record.runId, record.reply?.account, record.gmail?.account])
      const access = byRun.get(key) ?? (yield* accessFor(record))
      byRun.set(key, access)
      cards.push(present(record, access))
    }
    return { drafts: cards }
  })

  const change = Effect.fn("MailCards.change")(function* (sessionId: string, input: MailChange) {
    if (input.action === "edit" || input.action === "discard") {
      const updated = yield* drafts.change(sessionId, input)
      return present(updated, yield* accessFor(updated))
    }
    const before = yield* drafts.get(sessionId, input.ref)
    if (
      before.revision === input.revision + 2 &&
      sameJson(before.content, input.content) &&
      ((input.action === "send" && before.state === "sent") ||
        (input.action === "save" &&
          before.state === "draft" &&
          before.revision === before.savedRevision))
    )
      return present(before, yield* accessFor(before))
    if (before.revision !== input.revision || before.state !== "draft")
      return yield* rejected("This draft changed. Review the latest version first.")
    const run = yield* message
      .detachedRun(before)
      .pipe(Effect.mapError(() => rejected("This chat can no longer contact Gmail.")))
    const access = yield* accessFor(before)
    if (!access.actions.includes(input.action) || !access.accounts.includes(input.content.account))
      return yield* rejected("Your email permissions changed. Review the draft and account again.")
    const addressIssue = mailAddressProblem(input.content, kindOf(before))
    if (addressIssue)
      return yield* new MailStoreError({
        operation: "change",
        reason: "invalid",
        message: addressIssue
      })
    if (!input.content.to.trim() || !input.content.body.trim())
      return yield* new MailStoreError({
        operation: "change",
        reason: "invalid",
        message: "Enter a recipient and a message."
      })
    const updated = yield* drafts.change(sessionId, input).pipe(
      Effect.flatMap((draft) => dispatch(run, draft)),
      Effect.uninterruptible
    )
    return present(updated, yield* accessFor(updated))
  })
  return { recover, list, change }
})
