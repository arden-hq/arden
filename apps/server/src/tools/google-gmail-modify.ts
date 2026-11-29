import { ToolExecutionError } from "@arden-hq/loop"
import { gmailThreadUrl, gmailViewUrl, type GoogleAccount } from "@arden-hq/protocol/google"
import { isFulfilled } from "@arden-hq/std/attempt"
import { countOf } from "@arden-hq/std/count"
import { Schema } from "effect"

import { gmailThreadTarget } from "../connections/items/gmail.js"
import { MAX_CALL_TARGETS, type CallEffects } from "../execution/tool-effect.js"
import { defineServerTool, type ServerTool } from "./define.js"
import {
  googleServiceAccount,
  optBool,
  optionalAccountRefSchema,
  requiredAccountRefSchema,
  strList,
  type GoogleToolConnections
} from "./google-accounts.js"
import { GMAIL_API, header } from "./google-gmail-mime.js"
import { inBatches, parseThreadRef, threadRef } from "./google-gmail-refs.js"
import {
  decodeGoogle,
  googleReadMeta,
  googleWriteMeta,
  jsonInit,
  makeGoogleClient,
  urlWith
} from "./google-request.js"
import { defineGoogleTool, type GoogleGrantDescription } from "./google-tool-grant.js"
import { toolRefusal } from "./tool-failure.js"
import { approvalCard, opt, optArr, params } from "./tool-kit.js"

const MODIFY_GRANT: GoogleGrantDescription = {
  grant: "gmail_modify",
  what: "change Gmail messages",
  note: "Approving asks Google to let Arden change this mail."
}
const MAX_THREADS = MAX_CALL_TARGETS
const MAX_LABELS = 20
const MAX_RESTORE_MESSAGES = 1_000
type WriteOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "interrupted"; readonly cause: unknown }

interface GmailLabel {
  readonly id: string
  readonly name: string
  readonly type: "system" | "user"
}
interface MailboxFlags {
  readonly archive?: boolean
  readonly read?: boolean
  readonly starred?: boolean
  readonly important?: boolean
}
interface LabelChange {
  readonly add: ReadonlyArray<string>
  readonly remove: ReadonlyArray<string>
}
interface RestoreGroup {
  readonly message_ids: ReadonlyArray<string>
  readonly add_labels: ReadonlyArray<string>
  readonly remove_labels: ReadonlyArray<string>
}

const settleWrite = (settled: PromiseSettledResult<unknown> | undefined): WriteOutcome => {
  if (settled === undefined) return { kind: "interrupted", cause: undefined }
  if (isFulfilled(settled)) return { kind: "done" }
  return settled.reason instanceof ToolExecutionError
    ? { kind: "failed", reason: settled.reason.preview ?? settled.reason.message }
    : { kind: "interrupted", cause: settled.reason }
}

const failedReason = (outcome: WriteOutcome | undefined): string =>
  outcome?.kind === "failed" ? outcome.reason : "not attempted: the call was interrupted"

const flagLabelChanges = (flags: MailboxFlags): LabelChange => {
  const changes: Record<keyof LabelChange, Array<string>> = { add: [], remove: [] }
  const toggle = (on: boolean | undefined, label: string, whenOn: keyof LabelChange): void => {
    if (on === undefined) return
    const flipped: keyof LabelChange = whenOn === "add" ? "remove" : "add"
    changes[on ? whenOn : flipped].push(label)
  }
  toggle(flags.archive, "INBOX", "remove")
  toggle(flags.read, "UNREAD", "remove")
  toggle(flags.starred, "STARRED", "add")
  toggle(flags.important, "IMPORTANT", "add")
  return changes
}

const resolveLabelIds = (
  requested: ReadonlyArray<string>,
  labels: ReadonlyArray<Pick<GmailLabel, "id" | "name">>
): ReadonlyArray<string> => {
  const unknown: Array<string> = []
  const ids = requested.flatMap((value) => {
    const trimmed = value.trim()
    const wanted = trimmed.toLowerCase()
    const found =
      labels.find((l) => l.id === trimmed) ?? labels.find((l) => l.name.toLowerCase() === wanted)
    if (found === undefined) unknown.push(value)
    return found === undefined ? [] : [found.id]
  })
  if (unknown.length > 0) {
    throw toolRefusal(
      `No Gmail label matches ${unknown.map((v) => `"${v}"`).join(", ")}. Call email_label_list for the exact names; Arden does not create labels.`,
      "Unknown Gmail label"
    )
  }
  return ids
}

const mergeLabelChanges = (flags: LabelChange, labels: LabelChange): LabelChange => {
  const add = [...new Set([...flags.add, ...labels.add])]
  const remove = [...new Set([...flags.remove, ...labels.remove])]
  const both = add.filter((id) => remove.includes(id))
  if (both.length > 0) {
    throw toolRefusal(
      `The same label is both added and removed: ${both.join(", ")}.`,
      "Conflicting label changes"
    )
  }
  if (add.length === 0 && remove.length === 0) {
    throw toolRefusal(
      "email_update needs at least one change: archive, read, starred, important, add_labels or remove_labels.",
      "Nothing to change"
    )
  }
  return { add, remove }
}

const groupRestore = (
  entries: ReadonlyArray<{
    readonly ids: ReadonlyArray<string>
    readonly add: ReadonlyArray<string>
    readonly remove: ReadonlyArray<string>
  }>
): ReadonlyArray<RestoreGroup> => {
  const grouped = new Map<
    string,
    { add: ReadonlyArray<string>; remove: ReadonlyArray<string>; ids: Array<string> }
  >()
  for (const entry of entries) {
    if (entry.add.length === 0 && entry.remove.length === 0) continue
    const key = JSON.stringify([entry.add, entry.remove])
    const held = grouped.get(key) ?? { add: entry.add, remove: entry.remove, ids: [] }
    held.ids.push(...entry.ids)
    grouped.set(key, held)
  }
  return [...grouped.values()].map((g) => ({
    message_ids: g.ids,
    add_labels: g.add,
    remove_labels: g.remove
  }))
}

const changeVerbs = (
  request: MailboxFlags & {
    readonly add_labels?: ReadonlyArray<string>
    readonly remove_labels?: ReadonlyArray<string>
  }
): ReadonlyArray<string> => [
  ...(request.archive === undefined ? [] : [request.archive ? "archive" : "move to Inbox"]),
  ...(request.read === undefined ? [] : [request.read ? "mark read" : "mark unread"]),
  ...(request.starred === undefined ? [] : [request.starred ? "star" : "unstar"]),
  ...(request.important === undefined
    ? []
    : [request.important ? "mark important" : "mark not important"]),
  ...(request.add_labels?.length ? [`add ${request.add_labels.join(", ")}`] : []),
  ...(request.remove_labels?.length ? [`remove ${request.remove_labels.join(", ")}`] : [])
]

const decodeLabels = decodeGoogle(
  Schema.Struct({
    labels: optArr(
      Schema.Struct({
        id: Schema.NonEmptyString,
        name: Schema.String,
        type: opt(Schema.String)
      })
    )
  }),
  { service: "gmail", label: "label list" }
)

const decodeThreadSummary = decodeGoogle(
  Schema.Struct({
    id: Schema.NonEmptyString,
    messages: optArr(
      Schema.Struct({
        id: Schema.NonEmptyString,
        labelIds: optArr(Schema.String),
        payload: opt(
          Schema.Struct({
            headers: optArr(Schema.Struct({ name: Schema.String, value: Schema.String }))
          })
        )
      })
    )
  }),
  { service: "gmail", label: "thread" }
)

const threadCount = (count: number): string => `${countOf(count, "thread")}`

const gmailAccount = (google: GoogleToolConnections, accountRef: string): GoogleAccount => {
  const account = googleServiceAccount({
    accounts: google.accounts(),
    accountRef,
    service: "gmail"
  })
  if (account === undefined) {
    throw toolRefusal("Use the exact connected Gmail account email.", "Invalid Gmail account")
  }
  return account
}

const resolveTargets = (
  google: GoogleToolConnections,
  input: { readonly account_ref: string; readonly thread_refs: ReadonlyArray<string> }
) => {
  const account = gmailAccount(google, input.account_ref)
  const ids = new Set<string>()
  for (const value of input.thread_refs) {
    const ref = parseThreadRef(value)
    if (ref.account.toLowerCase() !== account.email.toLowerCase()) {
      throw toolRefusal(
        `thread_ref ${value} belongs to ${ref.account}, not ${account.email}. Use one account per call.`,
        "Account mismatch"
      )
    }
    ids.add(ref.id)
  }
  return { account, ids: [...ids] }
}

const threadRefsField = (verb: string) =>
  strList(
    `Exact thread_ref values returned by email_thread_search, email_search or email_thread_read, 1 to ${MAX_THREADS}. Every thread is ${verb}.`,
    3,
    2_048,
    MAX_THREADS,
    1
  )

export const gmailModifyTools = ({
  google,
  emails
}: {
  readonly google: GoogleToolConnections
  readonly emails: ReadonlyArray<string>
}): ReadonlyArray<ServerTool> => {
  const call = makeGoogleClient(google, "gmail")
  const accountField = requiredAccountRefSchema(
    "gmail",
    "Exact email address of the connected Gmail account that owns the threads. Every thread_ref must belong to it.",
    emails
  )
  const listLabels = async (accountRef: string | undefined, signal: AbortSignal) => {
    const response = await call(`${GMAIL_API}/labels`, accountRef, signal)
    const labels = (decodeLabels(response.value).labels ?? [])
      .map((label): GmailLabel => ({
        id: label.id,
        name: label.name,
        type: label.type === "system" ? "system" : "user"
      }))
      .sort(
        (a, b) =>
          Number(a.type === "user") - Number(b.type === "user") || a.name.localeCompare(b.name)
      )
    return { account: response.account.email, labels }
  }
  const readThread = async (account: string, id: string, signal: AbortSignal) => {
    const response = await call(
      urlWith(`${GMAIL_API}/threads/${encodeURIComponent(id)}`, {
        format: "metadata",
        metadataHeaders: ["From", "Subject"]
      }),
      account,
      signal
    )
    const thread = decodeThreadSummary(response.value)
    const messages = thread.messages ?? []
    return {
      id: thread.id,
      subject: header(messages[0]?.payload, "Subject") ?? "(no subject)",
      from: header(messages[0]?.payload, "From") ?? "",
      labels: [...new Set(messages.flatMap((item) => item.labelIds ?? []))],
      messages: messages.map((item) => ({ id: item.id, labels: item.labelIds ?? [] }))
    }
  }
  const threadListText = async (account: string, ids: ReadonlyArray<string>, signal: AbortSignal) =>
    (await inBatches(ids, (id) => readThread(account, id, signal), signal))
      .map((item) => {
        if (!isFulfilled(item)) return "(thread unavailable)"
        const t = item.value
        return `${t.subject}${t.from === "" ? "" : ` — ${t.from}`}`
      })
      .join("\n")
  const nameThreads = async (
    effects: CallEffects,
    account: string,
    ids: ReadonlyArray<string>,
    signal: AbortSignal
  ) => {
    const threads = (await inBatches(ids, (id) => readThread(account, id, signal), signal)).map(
      (item) => (isFulfilled(item) ? item.value : undefined)
    )
    await Promise.all(
      ids.map((id, index) =>
        effects.target({
          ...gmailThreadTarget(id),
          ...(threads[index] === undefined ? {} : { title: threads[index].subject }),
          href: gmailThreadUrl(account, id)
        })
      )
    )
    return threads
  }
  type ThreadUpdate = {
    readonly account_ref: string
    readonly thread_refs: ReadonlyArray<string>
  } & MailboxFlags & {
      readonly add_labels?: ReadonlyArray<string>
      readonly remove_labels?: ReadonlyArray<string>
    }
  type UpdateInput = Omit<ThreadUpdate, "thread_refs"> & {
    readonly thread_refs?: ReadonlyArray<string>
    readonly restore?: ReadonlyArray<RestoreGroup>
  }
  const withThreads = (input: UpdateInput): ThreadUpdate => {
    if (input.restore !== undefined) {
      if (Object.keys(input).some((k) => k !== "account_ref" && k !== "restore")) {
        throw toolRefusal(
          "restore stands alone: pass only account_ref and restore.",
          "Invalid restore"
        )
      }
      return { ...input, thread_refs: [] }
    }
    if (input.thread_refs === undefined) {
      throw toolRefusal(
        "email_update needs thread_refs, or restore from an earlier email_update result.",
        "Nothing to change"
      )
    }
    return { ...input, thread_refs: input.thread_refs }
  }
  const runBatch = async <Item, Result>(
    items: ReadonlyArray<Item>,
    fn: (item: Item) => Promise<Result>,
    signal: AbortSignal
  ) => {
    const settled = await inBatches(items, fn, signal)
    const outcomes = items.map((_, index) => settleWrite(settled[index]))
    if (!outcomes.some((o) => o.kind === "done")) {
      const stopped = outcomes.find((o) => o.kind === "interrupted")
      if (stopped?.kind === "interrupted" && stopped.cause !== undefined) throw stopped.cause
      signal.throwIfAborted()
    }
    return { settled, outcomes }
  }
  const plan = async (input: ThreadUpdate, signal: AbortSignal) => {
    const targets = resolveTargets(google, input)
    const named = [...(input.add_labels ?? []), ...(input.remove_labels ?? [])]
    const labels =
      named.length === 0 ? [] : (await listLabels(targets.account.email, signal)).labels
    const change = mergeLabelChanges(flagLabelChanges(input), {
      add: resolveLabelIds(input.add_labels ?? [], labels),
      remove: resolveLabelIds(input.remove_labels ?? [], labels)
    })
    return { ...targets, change }
  }
  return [
    defineServerTool({
      name: "email_label_list",
      summary: "Lists your Gmail labels.",
      discovery: { group: "email_organize" },
      description:
        "List the Gmail labels of one account: name, id and type (system or user). Use the names or ids with email_update add_labels and remove_labels.",
      parameters: params({ account_ref: optionalAccountRefSchema("gmail", emails) }),
      metadata: googleReadMeta("gmail", "List Gmail Labels", "List Gmail labels.", {
        background: true
      }),
      execute: async (input, ctx) => {
        const listed = await listLabels(input.account_ref, ctx.signal)
        return {
          result:
            listed.labels.length === 0
              ? "No Gmail labels."
              : listed.labels.map((l) => `${l.name} [${l.id}] (${l.type})`).join("\n"),
          preview: `${countOf(listed.labels.length, "label")}`,
          data: { account_ref: listed.account, labels: listed.labels }
        }
      }
    }),
    defineGoogleTool({
      google,
      grant: { ...MODIFY_GRANT, target: (input) => ({ accountRef: input.account_ref }) },
      name: "email_update",
      summary: "Archives, marks, stars or labels email conversations.",
      discovery: { group: "email_organize" },
      description: `Change the mailbox state of Gmail conversations in one batch: archive, mark read or unread, star, mark important, add or remove existing labels. Pass up to ${MAX_THREADS} thread_refs and every change at once. The result carries a restore array; to undo exactly, call email_update again with account_ref and that restore alone, which gives every message its own earlier labels back. Archive before trashing.`,
      parameters: Schema.toStandardSchemaV1(
        Schema.Struct({
          account_ref: accountField,
          thread_refs: opt(threadRefsField("changed")),
          archive: optBool(
            "true removes the threads from the Inbox; false moves them back to the Inbox."
          ),
          read: optBool("true marks the threads read; false marks them unread."),
          starred: optBool("true stars the threads; false removes the star."),
          important: optBool("true marks the threads important; false marks them not important."),
          add_labels: opt(
            strList(
              "Names or ids of existing labels to add. See email_label_list. Unknown labels are an error; labels are never created.",
              1,
              225,
              MAX_LABELS
            )
          ),
          remove_labels: opt(
            strList("Names or ids of existing labels to remove.", 1, 225, MAX_LABELS)
          ),
          restore: opt(
            Schema.Array(
              Schema.Struct({
                message_ids: Schema.Array(Schema.NonEmptyString).check(
                  Schema.isMinLength(1),
                  Schema.isMaxLength(MAX_RESTORE_MESSAGES)
                ),
                add_labels: Schema.Array(Schema.NonEmptyString),
                remove_labels: Schema.Array(Schema.NonEmptyString)
              })
            )
              .annotate({
                description:
                  "Undo of an earlier email_update: pass the restore array from its result exactly, with account_ref, and nothing else. Each message gets its own earlier labels back."
              })
              .check(Schema.isMinLength(1), Schema.isMaxLength(20))
          )
        })
      ),
      metadata: googleWriteMeta("gmail", "Update Email", "Change these Gmail threads.", {
        concurrency_group: "gmail_write",
        destructive: true,
        idempotent: true
      }),
      approvalPrompt: async (input, ctx) => {
        const account = gmailAccount(google, input.account_ref)
        if (input.restore !== undefined) {
          withThreads(input)
          const count = input.restore.reduce((sum, g) => sum + g.message_ids.length, 0)
          return approvalCard({
            preview: `Restore ${countOf(count, "message")}`,
            title: `Restore ${countOf(count, "message")} to how they were?`,
            approve_label: "Restore",
            fields: [["Account", account.email]]
          })
        }
        const { ids } = await plan(withThreads(input), ctx.signal)
        const verbs = changeVerbs(input).join(", ")
        const what = `${verbs.slice(0, 1).toUpperCase()}${verbs.slice(1)}`
        return approvalCard({
          preview: `${what}: ${threadCount(ids.length)}`,
          title: `${what} ${threadCount(ids.length)}?`,
          approve_label: "Update",
          fields: [["Account", account.email]],
          body: { label: "Threads", text: await threadListText(account.email, ids, ctx.signal) }
        })
      },
      execute: async (input, ctx, effects) => {
        if (input.restore !== undefined) {
          withThreads(input)
          const account = gmailAccount(google, input.account_ref)
          const sumIds = (items: ReadonlyArray<RestoreGroup>) =>
            items.reduce((sum, g) => sum + g.message_ids.length, 0)
          await effects.target({
            source: "gmail",
            objectId: `restore:${account.email}`,
            title: `Restored earlier labels on ${countOf(sumIds(input.restore), "message")}`,
            href: gmailViewUrl(account.email, "all")
          })
          const batches = input.restore.flatMap((group) =>
            Array.from(
              { length: Math.ceil(group.message_ids.length / MAX_RESTORE_MESSAGES) },
              (_, i) => ({
                ...group,
                message_ids: group.message_ids.slice(
                  i * MAX_RESTORE_MESSAGES,
                  (i + 1) * MAX_RESTORE_MESSAGES
                )
              })
            )
          )
          const { outcomes } = await runBatch(
            batches,
            (batch) =>
              call(`${GMAIL_API}/messages/batchModify`, account.email, ctx.signal, {
                init: jsonInit("POST", {
                  ids: batch.message_ids,
                  addLabelIds: batch.add_labels,
                  removeLabelIds: batch.remove_labels
                }),
                effects
              }),
            ctx.signal
          )
          const restored = sumIds(batches.filter((_, index) => outcomes[index]?.kind === "done"))
          const total = sumIds(batches)
          return {
            result:
              restored === total
                ? `Restored ${countOf(restored, "message")} to their earlier labels.`
                : `Restored ${restored} of ${total} messages; the rest were not changed.`,
            preview: `Restored ${restored} of ${total}`,
            data: { account_ref: account.email, restored, total }
          }
        }
        const { account, ids, change } = await plan(withThreads(input), ctx.signal)
        const read = await nameThreads(effects, account.email, ids, ctx.signal)
        const { settled, outcomes } = await runBatch(
          ids.map((id, index) => ({ id, read: read[index] })),
          async ({ id, read: named }) => {
            const before = named ?? (await readThread(account.email, id, ctx.signal))
            await call(
              `${GMAIL_API}/threads/${encodeURIComponent(id)}/modify`,
              account.email,
              ctx.signal,
              {
                init: jsonInit("POST", { addLabelIds: change.add, removeLabelIds: change.remove }),
                effects
              }
            )
            return before
          },
          ctx.signal
        )
        const threads = ids.map((id, index) => {
          const done = settled[index]
          const ref = threadRef(account.email, id)
          return done !== undefined && isFulfilled(done)
            ? {
                thread_ref: ref,
                changed: true as const,
                subject: done.value.subject,
                labels_before: done.value.labels,
                restore: groupRestore(
                  done.value.messages.map((msg) => ({
                    ids: [msg.id],
                    add: change.remove.filter((lid) => msg.labels.includes(lid)),
                    remove: change.add.filter((lid) => !msg.labels.includes(lid))
                  }))
                )
              }
            : { thread_ref: ref, changed: false as const, reason: failedReason(outcomes[index]) }
        })
        const changedThreads = threads.flatMap((item) => (item.changed ? [item] : []))
        const failed = threads.length - changedThreads.length
        const restoreAll = groupRestore(
          changedThreads
            .flatMap((item) => item.restore)
            .map((g) => ({ ids: g.message_ids, add: g.add_labels, remove: g.remove_labels }))
        )
        const verbs = changeVerbs(input).join(", ")
        return {
          result: [
            `${verbs.slice(0, 1).toUpperCase()}${verbs.slice(1)}: ${threadCount(changedThreads.length)} changed${failed === 0 ? "" : `, ${failed} not changed`}.`,
            restoreAll.length === 0
              ? "Nothing to restore."
              : `To undo exactly, call email_update with account_ref and restore = ${JSON.stringify(restoreAll)}.`,
            ...threads.map((item) =>
              item.changed
                ? `[${item.thread_ref}] ${item.subject} — labels before: ${item.labels_before.join(", ") || "none"}`
                : `[${item.thread_ref}] not changed: ${item.reason}`
            )
          ].join("\n"),
          preview: `Updated ${threadCount(changedThreads.length)}${failed === 0 ? "" : ` (${failed} not changed)`}`,
          data: {
            account_ref: account.email,
            added_label_ids: change.add,
            removed_label_ids: change.remove,
            restore: restoreAll,
            threads
          }
        }
      }
    }),
    defineGoogleTool({
      google,
      grant: { ...MODIFY_GRANT, target: (input) => ({ accountRef: input.account_ref }) },
      name: "email_trash",
      summary: "Moves email conversations to Gmail Trash.",
      discovery: { group: "email_organize" },
      description: `Move Gmail conversations to Trash, where Gmail keeps them 30 days before deleting them. Pass up to ${MAX_THREADS} thread_refs. There is no permanent delete. Prefer email_update archive for mail the user may want again.`,
      parameters: params({
        account_ref: accountField,
        thread_refs: threadRefsField("moved to Trash")
      }),
      metadata: googleWriteMeta("gmail", "Trash Email", "Move these Gmail threads to Trash.", {
        concurrency_group: "gmail_write",
        destructive: true,
        idempotent: true
      }),
      approvalPrompt: async (input, ctx) => {
        const { account, ids } = resolveTargets(google, input)
        return approvalCard({
          preview: `Trash ${threadCount(ids.length)}`,
          title: `Move ${threadCount(ids.length)} to Trash?`,
          approve_label: "Move to Trash",
          fields: [
            ["Account", account.email],
            ["Kept", "30 days in Gmail Trash, then deleted"]
          ],
          body: { label: "Threads", text: await threadListText(account.email, ids, ctx.signal) }
        })
      },
      execute: async (input, ctx, effects) => {
        const { account, ids } = resolveTargets(google, input)
        await nameThreads(effects, account.email, ids, ctx.signal)
        const { outcomes } = await runBatch(
          ids,
          (id) =>
            call(
              `${GMAIL_API}/threads/${encodeURIComponent(id)}/trash`,
              account.email,
              ctx.signal,
              {
                init: { method: "POST" },
                effects
              }
            ),
          ctx.signal
        )
        const threads = ids.map((id, index) => ({
          thread_ref: threadRef(account.email, id),
          trashed: outcomes[index]?.kind === "done",
          ...(outcomes[index]?.kind === "done" ? {} : { reason: failedReason(outcomes[index]) })
        }))
        const trashed = threads.filter((item) => item.trashed).length
        return {
          result: [
            `Moved ${threadCount(trashed)} to Gmail Trash${trashed === threads.length ? "" : `; ${threads.length - trashed} failed`}.`,
            "Gmail keeps them 30 days; the user can restore them from Trash.",
            ...threads.flatMap((item) =>
              item.trashed ? [] : [`[${item.thread_ref}] not trashed: ${item.reason ?? "failed"}`]
            )
          ].join("\n"),
          preview: `Trashed ${threadCount(trashed)}`,
          data: { account_ref: account.email, threads }
        }
      }
    })
  ]
}
