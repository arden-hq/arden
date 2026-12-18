import { PauseRequested } from "@arden-hq/loop"
import type { ApprovalMode } from "@arden-hq/protocol/permissions"
import { changes, newAutomation, everyTrigger } from "./fixtures/automation-input.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { AutomationId } from "../src/persistence/automations/model.js"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { GoogleConnectionError } from "../src/google/errors.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ApprovalPolicyStore } from "../src/persistence/permissions/approval-policy.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { emailComposeTool } from "../src/tools/email-compose.js"
import { makeCodeModeSdk } from "../src/tools/code-mode-sdk.js"
import { reachToolEntries } from "../src/tools/tool-catalog.js"
import { present } from "./kit.js"
import { account, text, layer, setup, approve, sendCard, saveCard } from "./fixtures/mail-cards.js"

it("offers the email editor as a direct action in chats and Spaces without Gmail", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { drafts, disconnect } = yield* setup
      disconnect()
      const tool = emailComposeTool(drafts)
      const tools = new Map([[tool.definition.name, tool]])
      for (const scope of ["all", "space"] as const) {
        const entries = reachToolEntries([tool.entry(() => ({ type: "object" }))], {
          scope,
          tools,
          bus: { sdk: makeCodeModeSdk([tool]), readOnly: false }
        })
        expect(entries).toMatchObject([
          { meta: { name: "email_compose", host: { reach: "action" } } }
        ])
      }
    }).pipe(Effect.provide(layer()))
  )
})

it("keeps offline cards in their chat, reads before revising, and rejects stale edits", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, disconnect, cards, posted, drafts } = yield* setup
      disconnect()
      const a = yield* start("A")
      const b = yield* start("B")
      const { compose } = yield* bind(a)
      const initial = yield* compose("first", { body: "Initial" })
      expect(initial.is_error).not.toBe(true)
      const first = present((yield* cards.list(a.sessionId)).drafts[0], "card")
      expect(first.actions).toEqual([])
      expect(first.content.body).toBe("Initial")
      expect((yield* cards.list(b.sessionId)).drafts).toEqual([])
      expect((yield* Effect.flip(drafts.get(b.sessionId, first.ref))).reason).toBe("not_found")
      const turn = yield* bind(a)
      const stale = yield* turn.compose("blind", { draft_ref: first.ref, body: "Blind change" })
      expect(stale.is_error).toBe(true)
      yield* turn.compose("read", { draft_ref: first.ref })
      const current = yield* cards.change(a.sessionId, { ...first, action: "edit", content: text })
      const raced = yield* turn.compose("stale", { draft_ref: first.ref, body: "Outdated" })
      expect(raced.is_error).toBe(true)
      expect((yield* turn.compose("again", { draft_ref: first.ref })).data?.body).toBe(text.body)
      yield* turn.compose("edit", { draft_ref: first.ref, subject: "Tomorrow" })
      expect((yield* drafts.get(a.sessionId, first.ref)).content).toEqual({
        ...text,
        subject: "Tomorrow"
      })
      expect(
        (yield* Effect.flip(cards.change(a.sessionId, { ...current, action: "discard" }))).reason
      ).toBe("conflict")
      expect(posted).toEqual([])
    }).pipe(Effect.provide(layer()))
  )
})

it("saves and updates the same Gmail draft after completion and sends the final edits once", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted } = yield* setup
      const a = yield* start("Mail")
      const { compose } = yield* bind(a)
      yield* compose("first", { body: "Initial" })
      yield* a.finish()
      const first = present((yield* cards.list(a.sessionId)).drafts[0], "card")
      expect(first.actions).toEqual(["save", "send"])
      const saved = yield* cards.change(a.sessionId, { ...first, action: "save", content: text })
      expect(saved.problem).toEqual({ kind: "none" })
      expect(yield* cards.change(a.sessionId, { ...first, action: "save", content: text })).toEqual(
        saved
      )
      expect(
        (yield* Effect.flip(
          cards.change(a.sessionId, {
            ...first,
            action: "save",
            content: { ...text, body: "different" }
          })
        )).reason
      ).toBe("conflict")
      expect(saved.gmail).toMatchObject({ kind: "saved", current: true })
      const updated = yield* cards.change(a.sessionId, {
        ...saved,
        action: "save",
        content: { ...text, body: "Updated" }
      })
      expect(updated.gmail).toMatchObject({ kind: "saved", current: true })
      const results = yield* Effect.all(
        Array.from({ length: 12 }, () =>
          Effect.result(
            cards.change(a.sessionId, {
              ...updated,
              action: "send",
              content: { ...text, body: "Sent version" }
            })
          )
        ),
        { concurrency: "unbounded" }
      )
      expect(results.some((r) => r._tag === "Success")).toBe(true)
      expect(
        (yield* cards.change(a.sessionId, {
          ...updated,
          action: "send",
          content: { ...text, body: "Sent version" }
        })).state
      ).toBe("sent")
      expect(
        (yield* Effect.flip(
          cards.change(a.sessionId, {
            ...updated,
            action: "send",
            content: { ...text, to: "other@example.org" }
          })
        )).reason
      ).toBe("conflict")
      expect(posted.map((r) => r.method)).toEqual(["POST", "GET", "PUT", "GET", "POST"])
      expect(posted[2]?.url).toMatch(/\/drafts\/draft-1$/u)
      expect(posted[4]?.url).toMatch(/\/drafts\/send$/u)
      expect(posted[4]?.body).toContain('"id":"draft-1"')
      expect((yield* cards.list(a.sessionId)).drafts).toHaveLength(0)
    }).pipe(Effect.provide(layer()))
  )
})

it("surfaces nested work in the parent and applies current restrictions when the user clicks", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, worker, rules, posted } = yield* setup
      const a = yield* start("Parent")
      const child = yield* worker(a, "work")
      const nested = yield* worker(child, "work")
      yield* (yield* bind(nested)).compose("nested", { body: "Nested" })
      const first = present((yield* cards.list(a.sessionId)).drafts[0], "child draft")
      expect(first.actions).toContain("send")
      yield* rules.save({
        list: { kind: "global" },
        source: { kind: "settings" },
        subject: { kind: "tool", tool: "email_send", server: null },
        decision: "never"
      })
      expect(
        (yield* Effect.flip(cards.change(a.sessionId, { ...first, action: "send", content: text })))
          .reason
      ).toBe("conflict")
      expect((yield* cards.list(a.sessionId)).drafts[0]?.actions).toEqual(["save"])
      expect(
        (yield* cards.change(a.sessionId, { ...first, action: "save", content: text })).gmail
      ).toMatchObject({ kind: "saved", current: true })
      expect(posted.map((r) => r.method)).toEqual(["POST"])
    }).pipe(Effect.provide(layer()))
  )
})

it("keeps the mailbox of a saved draft separate from a new card in the same run", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, connect, disconnect } = yield* setup
      const other = { ...account, id: "second", email: "other@example.org" }
      connect(other)
      const owner = yield* start("Accounts")
      const { compose, act } = yield* bind(owner)
      yield* compose("first", { body: text.body })
      const first = present((yield* cards.list(owner.sessionId)).drafts[0], "draft")
      const saved = yield* cards.change(owner.sessionId, {
        ...first,
        action: "save",
        content: text
      })
      expect(saved.accounts).toEqual([account.email])
      yield* compose("second", { body: "New message" })
      disconnect()
      connect(other)
      const { drafts } = yield* cards.list(owner.sessionId)
      expect(drafts.find((card) => card.ref === first.ref)).toMatchObject({
        accounts: [],
        actions: []
      })
      expect(drafts.find((card) => card.ref !== first.ref)).toMatchObject({
        accounts: [other.email],
        actions: ["save", "send"]
      })
      yield* compose("read", { draft_ref: first.ref })
      const blocked = yield* act("switch", "email_send", {
        ...sendCard(first.ref),
        account_ref: other.email
      })
      expect(blocked.preview).toBe("Check the email draft")
      expect(posted.map((entry) => entry.method)).toEqual(["POST"])
    }).pipe(Effect.provide(layer()))
  )
})

it("keeps local text when someone edits the Gmail copy and refuses to send an older version", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, externalEdit } = yield* setup
      const a = yield* start("Changed")
      yield* (yield* bind(a)).compose("card", { body: "Initial" })
      yield* a.finish()
      const first = present((yield* cards.list(a.sessionId)).drafts[0], "draft")
      const saved = yield* cards.change(a.sessionId, { ...first, action: "save", content: text })
      externalEdit()
      const next = yield* cards.change(a.sessionId, {
        ...saved,
        action: "save",
        content: { ...text, body: "My revision" }
      })
      expect(next).toMatchObject({
        state: "draft",
        content: { body: "My revision" },
        problem: { kind: "problem", text: "Draft changed in Gmail" }
      })
      const failed = yield* cards.change(a.sessionId, { ...next, action: "send" })
      expect(failed.problem).toEqual({ kind: "problem", text: "Draft changed in Gmail" })
      expect(posted.map((row) => row.method)).toEqual(["POST", "GET", "GET"])
      const moved = yield* Effect.flip(
        cards.change(a.sessionId, {
          ...failed,
          action: "edit",
          content: { ...text, account: "different@example.org" }
        })
      )
      expect(moved.reason).toBe("invalid")
    }).pipe(Effect.provide(layer()))
  )
})

it.each(["save", "send"] as const)("never repeats a %s with a missing receipt", async (action) => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, loseResponse } = yield* setup
      const a = yield* start("Unconfirmed")
      yield* (yield* bind(a)).compose("card", { body: "Local" })
      yield* a.finish()
      const first = present((yield* cards.list(a.sessionId)).drafts[0], "draft")
      loseResponse()
      const result = yield* cards.change(a.sessionId, { ...first, action, content: text })
      expect(result.state).toEqual("uncertain")
      expect(result.actions).toEqual([])
      expect((yield* Effect.flip(cards.change(a.sessionId, { ...result, action }))).reason).toBe(
        "conflict"
      )
      yield* cards.recover
      expect((yield* cards.list(a.sessionId)).drafts[0]?.state).toBe("uncertain")
      expect(posted).toHaveLength(1)
    }).pipe(Effect.provide(layer()))
  )
})

it("never widens a finished run or another tool while handling mail and recovers a claimed operation once", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, drafts } = yield* setup
      const a = yield* start("Interrupted")
      yield* (yield* bind(a)).compose("card", { body: "Draft" })
      yield* a.finish()
      const first = present((yield* cards.list(a.sessionId)).drafts[0], "draft")
      const held = yield* drafts.change(a.sessionId, { ...first, action: "send", content: text })
      const runs = yield* RunQueries
      expect(yield* runs.liveness(a.runId)).toBe("ended")
      expect(yield* runs.googleAccounts(a.runId, "gmail")).toEqual([])
      expect(yield* runs.googleAccounts(a.runId, "gmail", "wrong")).toEqual([])
      expect(
        yield* runs.googleAccounts(a.runId, "gmail", present(held.dispatchId, "dispatch"))
      ).toEqual([])
      yield* cards.recover
      yield* cards.recover
      const result = present((yield* cards.list(a.sessionId)).drafts[0], "unconfirmed draft")
      expect(result).toMatchObject({ state: "uncertain", actions: [], content: text })
      expect(posted).toHaveLength(0)
    }).pipe(Effect.provide(layer()))
  )
})

const automation = Effect.fn(function* (
  owner: { runId: string; sessionId: string },
  mode: ApprovalMode,
  destination?: string
) {
  const chat = yield* ChatWriteStore
  const executions = yield* ToolExecutionStore
  const catalog = yield* AutomationCatalog
  const queue = yield* AutomationQueue
  const call = {
    runId: owner.runId,
    sessionId: owner.sessionId,
    toolCallId: "schedule",
    toolName: "automation_create",
    arguments: {},
    changesState: true
  }
  yield* executions.begin(call)
  const item = yield* catalog.create(
    newAutomation({
      history: "chat",
      ...(destination === undefined
        ? {}
        : { chat: { kind: "yours" as const, session_id: destination } }),
      name: "Fixture",
      prompt: "Review",
      triggers: [everyTrigger("1h")],
      approval_mode: mode,
      idempotency_key: "1ae997e2-6cd6-493d-888c-149230eaaf57"
    }),
    "agent",
    call
  )
  yield* executions.complete(call, { content: "Created", preview: "Created" })
  const automationId = AutomationId.make(item.task_id)
  yield* queue.requestRun(automationId)
  const [lease] = yield* Effect.promise(async () =>
    queue.jobs.claim({ workerId: "tests", now: Date.now(), limit: 1, leaseDurationMs: 30_000 })
  )
  if (!lease || !lease.payload.sessionId) return yield* Effect.die("No automation lease")
  const sessionId = lease.payload.sessionId
  const parent = yield* chat.start({
    sessionId,
    clientId: "request",
    requestHash: "request",
    assistantMessageId: "automated-answer",
    automationLease: { id: lease.id, token: lease.token },
    automation: { automationId, name: item.name, attemptId: lease.payload.automationRunId },
    automationContextMode: "continue",
    automationPrompt: "Review",
    message: {
      message_id: "request",
      client_id: "request",
      content: "Review",
      created_at: new Date().toISOString(),
      role: "interaction",
      kind: "assignment",
      from: { source: "automation", id: automationId, name: item.name },
      automation: {
        context_mode: "continue",
        task_id: automationId,
        name: item.name,
        prompt: "Review"
      }
    }
  })
  return { automationId, runId: parent.runId, sessionId, activeMessages: parent.activeMessages }
})

it.each(["read_only", "ask", "safe", "allow"] as const)(
  "keeps the editor local across a %s chat, automation and their workers",
  async (mode) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, worker, bind, cards, posted, rules } = yield* setup
        const creator = yield* start("Owner")
        const job = yield* automation(creator, mode)
        const chat = yield* start("Conversation")
        yield* (yield* ApprovalPolicyStore).setSession({ sessionId: chat.sessionId, mode })
        const nested = yield* worker(job, "work")
        const deeper = yield* worker(nested, "work")
        const child = yield* worker(chat, "work")
        for (const [index, run] of [job, nested, deeper, chat, child].entries()) {
          const made = yield* (yield* bind(run)).compose("same-call", {
            subject: `Card ${index}`,
            body: "Draft only"
          })
          expect(made.is_error).not.toBe(true)
        }
        const inChat = (yield* cards.list(chat.sessionId)).drafts
        const inOwner = (yield* cards.list(creator.sessionId)).drafts
        expect(inOwner.map((d) => d.content.subject)).toEqual(["Card 2", "Card 1", "Card 0"])
        expect((yield* cards.list(job.sessionId)).drafts.map((d) => d.content.subject)).toEqual([
          "Card 2",
          "Card 1",
          "Card 0"
        ])
        expect((yield* cards.list(nested.sessionId)).drafts.map((d) => d.content.subject)).toEqual([
          "Card 2",
          "Card 1"
        ])
        expect((yield* cards.list(deeper.sessionId)).drafts.map((d) => d.content.subject)).toEqual([
          "Card 2"
        ])
        expect(inChat.map((d) => d.content.subject)).toEqual(["Card 4", "Card 3"])
        expect(posted).toHaveLength(0)
        for (const card of [...inOwner, ...inChat])
          expect(card.actions).toEqual(mode === "read_only" ? [] : ["save", "send"])
        const first = present(inOwner[0], "first draft")
        const patch = { ...first, action: "send" as const, content: text }
        if (mode === "read_only") {
          expect((yield* Effect.flip(cards.change(creator.sessionId, patch))).reason).toBe(
            "conflict"
          )
        } else {
          yield* rules.save({
            list: { kind: "automation", automationId: job.automationId },
            subject: { kind: "tool", tool: "email_draft", server: null },
            decision: "never",
            source: { kind: "settings" }
          })
          expect((yield* cards.list(creator.sessionId)).drafts.map((d) => d.actions)).toEqual([
            ["send"],
            ["send"],
            ["send"]
          ])
          expect(
            (yield* Effect.flip(cards.change(creator.sessionId, { ...patch, action: "save" })))
              .reason
          ).toBe("conflict")
          expect((yield* cards.change(creator.sessionId, patch)).state).toBe("sent")
        }
        yield* (yield* AutomationCatalog).update(
          job.automationId,
          changes({ kind: "prompt", prompt: "New instructions" }),
          "owner"
        )
        expect(
          (yield* cards.list(creator.sessionId)).drafts.every((card) => card.actions.length === 0)
        ).toBe(true)
        expect(posted).toHaveLength(mode === "read_only" ? 0 : 1)
      }).pipe(Effect.provide(layer()))
    )
  }
)

it("rejects unavailable drafts and accounts before offering a decision", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, disconnect, rules } = yield* setup
      const owner = yield* start("Not available")
      const policy = yield* ApprovalPolicyStore
      yield* policy.setSession({ sessionId: owner.sessionId, mode: "ask" })
      const { compose, act } = yield* bind(owner)
      yield* compose("first", {
        to: text.to,
        cc: [text.cc],
        subject: text.subject,
        body: text.body
      })
      const card = present((yield* cards.list(owner.sessionId)).drafts[0], "draft")
      const wrong = yield* act("wrong", "email_send", {
        ...sendCard(card.ref),
        account_ref: "other@example.org"
      })
      expect(wrong).toMatchObject({ is_error: true, preview: "Check the email account" })
      disconnect()
      const unavailable = yield* act("missing-account", "email_draft", saveCard(card.ref))
      expect(unavailable).toMatchObject({ is_error: true, preview: "Check the email draft" })
      yield* cards.change(owner.sessionId, { ...card, action: "discard" })
      const missing = yield* act("discarded", "email_send", sendCard(card.ref))
      expect(missing).toMatchObject({ is_error: true, preview: "Check the email draft" })
      yield* rules.save({
        list: { kind: "global" },
        subject: { kind: "tool", tool: "email_send", server: null },
        source: { kind: "settings" },
        decision: "never"
      })
      const denied = yield* act("denied", "email_send", sendCard(card.ref))
      expect(denied).toMatchObject({ host: { refusal: { rule: "user_deny" } } })
      expect(posted).toEqual([])
    }).pipe(Effect.provide(layer()))
  )
})

it("ties a follow-up to the last observed version, exact target and Gmail draft", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted } = yield* setup
      const origin = yield* start("Later")
      yield* (yield* bind(origin)).compose("card", { body: "Earlier" })
      const card = present((yield* cards.list(origin.sessionId)).drafts[0], "draft")
      const version = yield* cards.change(origin.sessionId, {
        ...card,
        action: "edit",
        content: text
      })
      yield* origin.finish()
      const follow = yield* bind(yield* start("Later-turn", origin.sessionId))
      expect((yield* follow.act("blind", "email_send", sendCard(card.ref), approve)).is_error).toBe(
        true
      )
      yield* follow.compose("read", { draft_ref: card.ref })
      for (const [index, patch] of [
        { recipient: "another@example.org" },
        { body: "Earlier" },
        { subject: "Unreviewed" },
        { cc: [] },
        { html: true }
      ].entries()) {
        expect(
          (yield* follow.act(
            `wrong${index}`,
            "email_send",
            { ...sendCard(card.ref), ...patch },
            approve
          )).is_error
        ).toBe(true)
      }
      expect(posted).toEqual([])
      const saved = yield* follow.act("save", "email_draft", saveCard(version.ref), approve)
      expect(saved.is_error, saved.content).not.toBe(true)
      expect((yield* cards.list(origin.sessionId)).drafts[0]?.gmail).toMatchObject({
        kind: "saved",
        current: true
      })
      yield* follow.compose("refresh", { draft_ref: card.ref })
      const sent = yield* follow.act("send", "email_send", sendCard(card.ref), approve)
      expect(sent.is_error, sent.content).not.toBe(true)
      expect((yield* follow.act("again", "email_send", sendCard(card.ref), approve)).is_error).toBe(
        true
      )
      expect(posted.map((row) => row.method)).toEqual(["POST", "GET", "POST"])
      expect(posted[2]?.url).toMatch(/\/drafts\/send$/u)
      expect((yield* cards.list(origin.sessionId)).drafts).toHaveLength(0)
    }).pipe(Effect.provide(layer()))
  )
})

it.each(["send", "save", "direct", "stale"] as const)(
  "resumes a real deferred %s request on the same card",
  async (action) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, bind, worker, cards, posted, resume, settled } = yield* setup
        const owner = yield* start("Mail")
        const job = yield* automation(owner, "ask")
        const workerRun = yield* worker(job, "work")
        const bot = yield* bind(workerRun)
        yield* bot.compose("first", { body: "First" })
        const card = present((yield* cards.list(owner.sessionId)).drafts[0], "card")
        const changed = yield* cards.change(owner.sessionId, {
          ...card,
          action: "edit",
          content: text
        })
        yield* bot.compose("read", { draft_ref: card.ref })
        if (action === "direct") yield* bot.act("decision", "email_draft", saveCard(card.ref))
        else yield* bot.act("decision", "email_send", sendCard(card.ref))
        expect(posted).toEqual([])
        if (action === "stale")
          yield* cards.change(owner.sessionId, {
            ...changed,
            action: "edit",
            content: { ...text, to: "elsewhere@example.org" }
          })
        const decision = yield* resume(
          workerRun.runId,
          "decision",
          { subject: "New subject", body: "Final text", omit_attachments: [] },
          action === "save"
        )
        expect(decision).toBe("decided")
        expect((yield* settled(workerRun.sessionId, "decision"))?.isError).toBe(action === "stale")
        if (action === "stale") {
          expect(posted).toEqual([])
          expect((yield* cards.list(owner.sessionId)).drafts[0]?.content.to).toBe(
            "elsewhere@example.org"
          )
        } else {
          expect(
            posted,
            JSON.stringify(yield* settled(workerRun.sessionId, "decision"))
          ).toHaveLength(1)
          expect(posted[0]?.url).toContain(action === "send" ? "/messages/send" : "/drafts")
          const after = (yield* cards.list(owner.sessionId)).drafts
          if (action === "send") expect(after).toHaveLength(0)
          else
            expect(after[0]).toMatchObject({
              gmail: { current: true },
              content: { subject: "New subject", body: "Final text" }
            })
        }
      }).pipe(Effect.provide(layer()))
    )
  }
)

it.each(["attach", "omit", "changed"] as const)(
  "checks real pinned bytes on a deferred Gmail draft with attachment case %s",
  async (check) => {
    const dir = await mkdtemp(join(tmpdir(), "arden-mail-"))
    const path = join(dir, "fixture.txt")
    try {
      await writeFile(path, "file test")
      await Effect.runPromise(
        Effect.gen(function* () {
          const { start, bind, posted, resume, settled } = yield* setup
          const owner = yield* start("Files")
          const job = yield* automation(owner, "ask")
          const sender = yield* bind(job)
          yield* sender.act("files", "email_draft", {
            to: [text.to],
            body: "First",
            subject: "Files",
            attachments: [{ path }],
            account_ref: account.email
          })
          expect(posted).toHaveLength(0)
          if (check === "changed") yield* Effect.promise(() => writeFile(path, "new bytes"))
          expect(
            yield* resume(job.runId, "files", {
              subject: "Report",
              body: "Second",
              omit_attachments: check === "omit" ? [0] : []
            })
          ).toBe("decided")
          expect((yield* settled(job.sessionId, "files"))?.isError).toBe(check === "changed")
          if (check === "changed") expect(posted).toHaveLength(0)
          else {
            expect(posted, JSON.stringify(yield* settled(job.sessionId, "files"))).toHaveLength(1)
            const fullMessage = Schema.decodeUnknownSync(
              Schema.fromJsonString(
                Schema.Struct({ message: Schema.Struct({ raw: Schema.String }) })
              )
            )(present(posted[0], "save").body)
            const mime = Buffer.from(fullMessage.message.raw, "base64url").toString("utf8")
            expect(mime.includes("fixture.txt")).toBe(check === "attach")
            expect(mime.includes(Buffer.from("file test").toString("base64"))).toBe(
              check === "attach"
            )
            expect(mime).toContain("Content-Transfer-Encoding: 8bit\r\n\r\nSecond")
            expect(mime).toContain(Buffer.from("Report").toString("base64"))
          }
        }).pipe(Effect.provide(layer()))
      )
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  }
)

it("restores edits from disk and never repeats a dispatch whose result was lost on restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "arden-mail-restart-"))
  const filename = join(root, "test.sqlite")
  try {
    const { sessionId, editable, interrupted, completed } = await Effect.runPromise(
      Effect.gen(function* () {
        const { start, bind, cards, drafts, posted } = yield* setup
        const origin = yield* start("Restart")
        const { compose } = yield* bind(origin)
        for (const name of ["editable", "interrupted", "completed"])
          yield* compose(name, { body: name })
        yield* origin.finish()
        const open = (yield* cards.list(origin.sessionId)).drafts
        const editable = yield* cards.change(origin.sessionId, {
          ...present(open[2], "editable"),
          action: "edit",
          content: text
        })
        const interrupted = yield* drafts.change(origin.sessionId, {
          ...present(open[1], "interrupted"),
          action: "send",
          content: text
        })
        const completed = {
          ...present(open[0], "completed"),
          action: "send" as const,
          content: text
        }
        expect((yield* cards.change(origin.sessionId, completed)).state).toBe("sent")
        expect(posted).toHaveLength(1)
        return { sessionId: origin.sessionId, editable, interrupted, completed }
      }).pipe(Effect.provide(layer(filename)))
    )
    await Effect.runPromise(
      Effect.gen(function* () {
        const { cards, posted } = yield* setup
        yield* cards.recover
        const opened = (yield* cards.list(sessionId)).drafts
        expect(opened).toHaveLength(2)
        expect(opened[1]).toEqual(editable)
        expect(opened[0]).toMatchObject({
          ref: interrupted.ref,
          state: "uncertain",
          content: text,
          actions: []
        })
        expect((yield* cards.change(sessionId, completed)).state).toBe("sent")
        expect(
          (yield* Effect.flip(
            cards.change(sessionId, { ...present(opened[0], "interrupted"), action: "send" })
          )).reason
        ).toBe("conflict")
        expect(posted).toEqual([])
      }).pipe(Effect.provide(layer(filename)))
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("refuses to act on copied chat text when a card is open while allowing an explicitly separate message", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted } = yield* setup
      const origin = yield* start("Stale")
      const { compose, act } = yield* bind(origin)
      yield* compose("original", { to: text.to, body: "Noon" })
      const first = present((yield* cards.list(origin.sessionId)).drafts[0], "card")
      const edited = yield* cards.change(origin.sessionId, {
        ...first,
        action: "edit",
        content: text
      })
      for (const name of ["email_send", "email_draft"] as const) {
        const { draft_ref, ...args } =
          name === "email_send" ? sendCard(first.ref, "Noon") : saveCard(first.ref, "Noon")
        const result = yield* act(`unlinked-${name}`, name, args, approve)
        expect(result.is_error).toBe(true)
        expect(result.content).toContain(draft_ref)
      }
      expect(posted).toEqual([])
      const separate = yield* act(
        "fresh",
        "email_send",
        { ...sendCard("new"), recipient: "lee@example.org" },
        approve
      )
      expect(separate.is_error, separate.content).not.toBe(true)
      expect((yield* cards.list(origin.sessionId)).drafts).toEqual([edited])
      expect(posted).toHaveLength(1)
    }).pipe(Effect.provide(layer()))
  )
})

it.each(["email_send", "email_draft"] as const)(
  "requires an automation's explicit Ask on %s in a later turn of the same chat",
  async (name) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, bind, cards, posted, rules, chat } = yield* setup
        const owner = yield* start("Owner")
        const destination = yield* start("Shared")
        yield* destination.finish()
        const job = yield* automation(owner, "allow", destination.sessionId)
        expect(job.sessionId).toBe(destination.sessionId)
        const list = { kind: "automation", automationId: job.automationId } as const
        yield* rules.save({
          list,
          subject: { kind: "tool", tool: name, server: null },
          decision: "ask",
          source: { kind: "settings" }
        })
        if (name === "email_send")
          yield* rules.save({
            list,
            subject: { kind: "tool", tool: "email_draft", server: null },
            decision: "never",
            source: { kind: "settings" }
          })
        const worker = yield* bind(job)
        yield* worker.compose("first", {
          body: text.body,
          to: text.to,
          cc: [text.cc],
          subject: text.subject,
          account_ref: text.account
        })
        const card = present((yield* cards.list(job.sessionId)).drafts[0], "draft")
        yield* chat.finish({
          runId: job.runId,
          messages: [
            ...job.activeMessages,
            {
              role: "assistant",
              message_id: "automated-answer",
              content: "Drafted.",
              created_at: new Date().toISOString()
            }
          ]
        })
        const policy = yield* ApprovalPolicyStore
        yield* policy.setSession({ sessionId: job.sessionId, mode: "allow" })
        const next = yield* start("Follow-up", job.sessionId)
        const turn = yield* bind(next)
        yield* turn.compose("read", { draft_ref: card.ref })
        const args = name === "email_send" ? sendCard(card.ref) : saveCard(card.ref)
        const prompt = yield* Effect.promise(() =>
          turn.bound.execute({ toolCallId: "request", name, args }).catch((error: unknown) => {
            if (error instanceof PauseRequested && error.reason === "approval") return error
            throw error
          })
        )
        expect(posted).toEqual([])
        expect(prompt).toMatchObject({
          presentation: { editable: { kind: "arguments" } },
          data: { local_mail: { ref: card.ref, revision: card.revision } }
        })
        const data = present(prompt.data, "approval")
        const accepted = yield* turn.act("request", name, args, { ...approve, data })
        expect(accepted.is_error, accepted.content).not.toBe(true)
        expect(posted.map((row) => row.method)).toEqual(["POST"])
      }).pipe(Effect.provide(layer()))
    )
  }
)

it("accepts Auto review from a worker's parent under the same rules", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, worker, cards, allowReview, posted } = yield* setup
      const parent = yield* start("Parent")
      const policy = yield* ApprovalPolicyStore
      yield* policy.setSession({ sessionId: parent.sessionId, mode: "safe" })
      const child = yield* bind(yield* worker(parent, "work"))
      yield* child.compose("draft", { body: "First" })
      const card = present((yield* cards.list(parent.sessionId)).drafts[0], "draft")
      yield* cards.change(parent.sessionId, { ...card, action: "edit", content: text })
      const turn = yield* bind(parent)
      yield* turn.compose("read", { draft_ref: card.ref })
      allowReview()
      const sent = yield* turn.act("send", "email_send", sendCard(card.ref))
      expect(sent.is_error, sent.content).not.toBe(true)
      expect(posted.map((p) => p.method)).toEqual(["POST"])
    }).pipe(Effect.provide(layer()))
  )
})

it("keeps an interrupted draft editable when the linked Gmail check never reached the write", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, onRead } = yield* setup
      const owner = yield* start("Interrupted")
      const { compose, bound } = yield* bind(owner)
      yield* compose("first", { body: text.body })
      const card = present((yield* cards.list(owner.sessionId)).drafts[0], "draft")
      const saved = yield* cards.change(owner.sessionId, { ...card, content: text, action: "save" })
      yield* compose("read", { draft_ref: saved.ref })
      const stop = new AbortController()
      onRead(async () => stop.abort())
      yield* Effect.result(
        Effect.tryPromise(() =>
          bound.execute({
            toolCallId: "send",
            name: "email_send",
            args: sendCard(saved.ref),
            approval: approve,
            signal: stop.signal
          })
        )
      )
      expect(stop.signal.aborted).toBe(true)
      expect(posted.map((p) => p.method)).toEqual(["POST", "GET"])
      expect((yield* cards.list(owner.sessionId)).drafts).toMatchObject([
        { state: "draft", actions: ["save", "send"], content: text, problem: { kind: "problem" } }
      ])
    }).pipe(Effect.provide(layer()))
  )
})

it("does not let the parent bypass the worker's automation permissions on follow-up", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, bind, cards, posted, worker, rules } = yield* setup
      const owner = yield* start("Parent follow-up")
      const job = yield* automation(owner, "ask")
      const nested = yield* worker(job, "work")
      yield* (yield* bind(nested)).compose("source", { body: "First version" })
      const draft = present((yield* cards.list(owner.sessionId)).drafts[0], "worker")
      yield* cards.change(owner.sessionId, { ...draft, action: "edit", content: text })
      const { compose, act } = yield* bind(owner)
      yield* compose("read", { draft_ref: draft.ref })
      yield* rules.save({
        list: { kind: "automation", automationId: job.automationId },
        subject: { kind: "tool", tool: "email_send", server: null },
        decision: "never",
        source: { kind: "settings" }
      })
      const denied = yield* act("denied", "email_send", sendCard(draft.ref), approve)
      expect(denied.is_error).toBe(true)
      expect(posted).toEqual([])
      const saved = yield* act("saved", "email_draft", saveCard(draft.ref), approve)
      expect(saved.is_error, saved.content).not.toBe(true)
      expect(posted.map((p) => p.method)).toEqual(["POST"])
    }).pipe(Effect.provide(layer()))
  )
})

it("leaves a cancelled worker's draft accessible for copying but stops its actions", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, worker, bind, cards, posted, chat } = yield* setup
      const owner = yield* start("Cancel")
      const nested = yield* worker(owner, "work")
      yield* (yield* bind(nested)).compose("cancelled", { body: "Please preserve this." })
      const first = present((yield* cards.list(owner.sessionId)).drafts[0], "draft")
      expect(first.actions).toContain("send")
      yield* chat.cancel({ runId: nested.runId })
      expect((yield* cards.list(owner.sessionId)).drafts[0]).toMatchObject({
        content: first.content,
        actions: []
      })
      expect(
        (yield* Effect.flip(
          cards.change(owner.sessionId, { ...first, action: "send", content: text })
        )).reason
      ).toBe("conflict")
      expect(posted).toEqual([])
    }).pipe(Effect.provide(layer()))
  )
})

it.each(["transport", "server", "missing", "auth", "revoked"] as const)(
  "handles a %s failure at the provider boundary",
  async (kind) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, bind, cards, posted, onRead, fail, rules } = yield* setup
        const owner = yield* start(kind)
        yield* (yield* bind(owner)).compose("first", { body: "Hello" })
        const draft = present((yield* cards.list(owner.sessionId)).drafts[0], "draft")
        const linked = kind === "missing" || kind === "revoked"
        const initial = linked
          ? yield* cards.change(owner.sessionId, { ...draft, action: "save", content: text })
          : draft
        if (kind === "revoked")
          onRead(async () => {
            await Effect.runPromise(
              rules.save({
                list: { kind: "global" },
                source: { kind: "settings" },
                subject: { kind: "tool", tool: "email_send", server: null },
                decision: "never"
              })
            )
          })
        else
          fail(
            new GoogleConnectionError({
              reason: (
                {
                  auth: "auth_required",
                  missing: "not_found",
                  server: "provider",
                  transport: "provider"
                } as const
              )[kind],
              message: "The test provider failed",
              diagnostic:
                kind === "transport"
                  ? { kind: "transport", retryable: false }
                  : {
                      kind: "http",
                      status: { auth: 401, missing: 404, server: 503 }[kind],
                      reason: ({ auth: "auth", missing: "request", server: "provider" } as const)[
                        kind
                      ],
                      retryAfterMs: undefined,
                      retryable: false
                    }
            })
          )
        const result = yield* cards.change(owner.sessionId, {
          ...initial,
          action: "send",
          content: text
        })
        expect(result.content).toEqual(text)
        expect(result.problem.kind).toBe("problem")
        const uncertain = kind === "transport" || kind === "server"
        expect(result.state).toBe(uncertain ? "uncertain" : "draft")
        if (kind === "auth")
          expect(result.problem).toMatchObject({ text: "Reconnect Gmail in Settings" })
        if (uncertain) {
          expect(result.actions).toEqual([])
          expect(
            (yield* Effect.flip(cards.change(owner.sessionId, { ...result, action: "send" })))
              .reason
          ).toBe("conflict")
        }
        expect(posted.map((p) => p.method)).toEqual(linked ? ["POST", "GET"] : ["POST"])
      }).pipe(Effect.provide(layer()))
    )
  }
)
