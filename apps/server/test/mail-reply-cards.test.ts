import { PauseRequested } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { ApprovalPolicyStore } from "../src/persistence/permissions/approval-policy.js"
import { threadRef } from "../src/tools/google-gmail-refs.js"
import { present } from "./kit.js"
import {
  account,
  originalMail,
  reference,
  layer,
  setup,
  approve,
  sendCard
} from "./fixtures/mail-cards.js"

const reviewedReply = { reply_to_message_ref: reference, body: "Yes, Friday works." }
const replyArgs = (draft_ref: string, all = false) => ({
  draft_ref,
  message_ref: reference,
  reply_all: all,
  body: reviewedReply.body
})
const replyMime = (row: { body: string }) => {
  const parsed = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ message: Schema.Struct({ raw: Schema.String, threadId: Schema.String }) })
    )
  )(row.body)
  expect(parsed.message.threadId).toBe(originalMail.threadId)
  return Buffer.from(parsed.message.raw, "base64url").toString("utf8")
}

it.each([
  { all: true, to: "team@example.org" },
  { all: false, to: "team@example.org" },
  { all: true, to: "team@example.org, another@example.org" }
])("confirms a reply to $to without rereading the thread (all=$all)", async ({ all, to }) => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, rules, incoming } = yield* setup
      const header = present(
        incoming.payload.headers.find((h) => h.name === "Reply-To"),
        "Reply-To"
      )
      if (to.includes(",")) header.value = to
      const owner = yield* start("Thread")
      const run = yield* bind(owner)
      expect((yield* run.compose("beforeRead", reviewedReply)).is_error).toBe(true)
      expect(posted).toEqual([])
      const read = all
        ? yield* run.act(
            "read-thread",
            "email_thread_read",
            { thread_ref: threadRef(account.email, originalMail.threadId) },
            approve
          )
        : yield* run.act("read-message", "email_read", { message_ref: reference }, approve)
      expect(read.is_error, read.content).not.toBe(true)
      expect(
        (yield* run.compose("overrides", { ...reviewedReply, to: "other@example.org" })).is_error
      ).toBe(true)
      const created = yield* run.compose("reply", { ...reviewedReply, reply_all: all })
      expect(created.is_error, created.content).not.toBe(true)
      const first = present((yield* cards.list(owner.sessionId)).drafts[0], "reply")
      expect(first).toMatchObject({
        kind: all ? "reply_all" : "reply",
        content: {
          to,
          cc: all ? "mira@example.org, lee@example.org" : "",
          subject: "Re: Agenda",
          account: account.email
        }
      })
      for (const key of ["account", "subject", "to", "cc"]) {
        const swapped = yield* Effect.flip(
          cards.change(owner.sessionId, {
            ...first,
            action: "send",
            content: { ...first.content, [key]: "wrong@example.org" }
          })
        )
        expect(["invalid", "conflict"]).toContain(swapped.reason)
      }
      yield* rules.save({
        list: { kind: "global" },
        source: { kind: "settings" },
        subject: { kind: "tool", tool: "email_send", server: null },
        decision: "never"
      })
      yield* owner.finish()
      expect(posted.map((p) => p.method)).toEqual(["GET"])
      const edited = { ...first.content, body: "Friday works at 1." }
      const saved = yield* cards.change(owner.sessionId, {
        ...first,
        content: edited,
        action: "save"
      })
      expect(saved.gmail, JSON.stringify(saved.problem)).toMatchObject({
        kind: "saved",
        current: true
      })
      const sent = yield* cards.change(owner.sessionId, { ...saved, action: "send" })
      expect(sent.state, JSON.stringify(sent.problem)).toBe("sent")
      expect(posted.map((p) => p.method)).toEqual(["GET", "POST", "GET", "POST"])
      for (const post of posted.filter((p) => p.method === "POST")) {
        const raw = replyMime(post)
        expect(raw).toContain(`To: ${to}`)
        expect(raw).toContain("In-Reply-To: <agenda@example.org>")
        expect(raw).toContain("References: <first@example.org> <agenda@example.org>")
        expect(raw.includes("Cc: mira@example.org, lee@example.org")).toBe(all)
        expect(raw).toContain(edited.body)
      }
    }).pipe(Effect.provide(layer()))
  )
})

it("checks the original reply account even when the caller omits account_ref", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, worker, cards, registry, connect, disconnect, posted } = yield* setup
      const owner = yield* start("Reply accounts")
      const child = yield* worker(owner, "work")
      const nested = yield* bind(yield* worker(child, "work"))
      yield* nested.act("read", "email_read", { message_ref: reference }, approve)
      yield* nested.compose("reply", reviewedReply)
      const other = { ...account, id: "other", email: "other@example.org" }
      connect(other)
      const card = present((yield* cards.list(child.sessionId)).drafts[0], "reply")
      const { run } = yield* bind(child)
      const limited = yield* registry.runToolset({
        ...run,
        policy: { ...run.policy, google_accounts: [{ service: "gmail", account_id: other.id }] }
      })
      yield* Effect.promise(() =>
        expect(
          limited.execute({ toolCallId: "wrong", name: "email_reply", args: replyArgs(card.ref) })
        ).rejects.toMatchObject({ preview: "Check the email draft" })
      )
      expect(card.accounts).toEqual([account.email])
      disconnect()
      connect(other)
      expect((yield* cards.list(owner.sessionId)).drafts[0]).toMatchObject({
        accounts: [],
        actions: []
      })
      expect(posted.map((entry) => entry.method)).toEqual(["GET"])
    }).pipe(Effect.provide(layer()))
  )
})

it("follows up on the same reply and checks email_reply independently of email_send", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, rules } = yield* setup
      const owner = yield* start("Follow-up reply")
      const active = yield* bind(owner)
      yield* active.act("read", "email_read", { message_ref: reference }, approve)
      yield* active.compose("reply", reviewedReply)
      const card = present((yield* cards.list(owner.sessionId)).drafts[0], "reply")
      yield* owner.finish()
      const turn = yield* bind(yield* start("Reply-turn", owner.sessionId))
      const current = yield* turn.compose("check", { draft_ref: card.ref })
      expect(current.data).toMatchObject({
        body: reviewedReply.body,
        reply_to_message_ref: reference,
        reply_all: false
      })
      for (const [index, update] of [
        { reply_all: true },
        { message_ref: `${account.email}:11` },
        { body: "stale" }
      ].entries()) {
        const blocked = yield* turn.act(
          `bad${index}`,
          "email_reply",
          { ...replyArgs(card.ref), ...update },
          approve
        )
        expect(blocked.is_error).toBe(true)
      }
      expect(
        (yield* turn.act("wrong-tool", "email_send", sendCard(card.ref), approve)).is_error
      ).toBe(true)
      const saved = yield* turn.act(
        "save",
        "email_draft",
        { ...reviewedReply, draft_ref: card.ref },
        approve
      )
      expect(saved.is_error, saved.content).not.toBe(true)
      yield* turn.compose("check-again", { draft_ref: card.ref })
      yield* rules.save({
        list: { kind: "global" },
        source: { kind: "settings" },
        subject: { kind: "tool", tool: "email_reply", server: null },
        decision: "never"
      })
      const latest = present((yield* cards.list(owner.sessionId)).drafts[0], "saved reply")
      expect(latest.actions).toEqual(["save"])
      expect(
        (yield* Effect.flip(cards.change(owner.sessionId, { ...latest, action: "send" }))).reason
      ).toBe("conflict")
      expect(
        (yield* turn.act("send-reply", "email_reply", replyArgs(card.ref), approve)).is_error
      ).toBe(true)
      expect(posted.map((p) => p.method)).toEqual(["GET", "POST"])
    }).pipe(Effect.provide(layer()))
  )
})

it("reopens a reply-all in a different turn, then saves and sends exactly that Gmail draft", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted } = yield* setup
      const owner = yield* start("Reply draft")
      const active = yield* bind(owner)
      yield* active.act("read", "email_read", { message_ref: reference }, approve)
      yield* active.compose("make-reply", { ...reviewedReply, reply_all: true })
      const card = present((yield* cards.list(owner.sessionId)).drafts[0], "reply")
      yield* owner.finish()
      yield* (yield* ApprovalPolicyStore).setSession({ sessionId: owner.sessionId, mode: "ask" })
      const turn = yield* bind(yield* start("Review reply", owner.sessionId))
      yield* turn.compose("check", { draft_ref: card.ref })
      const saved = yield* turn.act(
        "save",
        "email_draft",
        { ...reviewedReply, reply_all: true, draft_ref: card.ref },
        approve
      )
      expect(saved.is_error, saved.content).not.toBe(true)
      yield* turn.compose("check-again", { draft_ref: card.ref })
      const args = replyArgs(card.ref, true)
      const incomplete = yield* turn.act("missing", "email_reply", args, approve)
      expect(incomplete.is_error).toBe(true)
      expect(incomplete.content).toContain("recipient envelope")
      const approval = yield* Effect.promise(async () => {
        try {
          await turn.bound.execute({ toolCallId: "send", name: "email_reply", args })
        } catch (error) {
          if (error instanceof PauseRequested && error.reason === "approval" && error.data)
            return { ...approve, data: error.data }
          throw error
        }
        throw new Error("Expected a reply approval")
      })
      const sent = yield* turn.act("send", "email_reply", args, approval)
      expect(sent.is_error, sent.content).not.toBe(true)
      expect(posted.map((p) => p.method)).toEqual(["GET", "POST", "GET", "POST"])
      const write = present(posted.at(-1), "reply")
      expect(write.url).toMatch(/drafts\/send$/u)
      expect(replyMime(write)).toContain("Cc: mira@example.org, lee@example.org")
      expect((yield* cards.list(owner.sessionId)).drafts).toHaveLength(0)
    }).pipe(Effect.provide(layer()))
  )
})
