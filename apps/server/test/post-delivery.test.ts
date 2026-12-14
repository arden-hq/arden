import { SPACE_CHANGE, SPACE_EXPECTED, SPACE_PROACTIVITY } from "@arden-hq/protocol/spaces"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { noticeTier, notifyOwner } from "@arden-hq/protocol/notifications"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { PostStore } from "../src/persistence/posts/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { loadActiveContext } from "../src/persistence/sqlite/session-rows.js"
import { recentNotices } from "../src/persistence/sqlite/notices.js"
import { postDeliveryId } from "../src/persistence/sqlite/run-post.js"
import { publicPage } from "../src/persistence/work/public.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { AT, automationId, setup } from "./post-delivery-kit.js"

it("a post lands in its Space chat as an unread assistant message, with a notice and no run", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain, message } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const posted = yield* post(1, { spaceId: taxes.space_id, text: "The bank wrote back." })
      expect(yield* message(posted.sessionId, posted.messageId)).toBeUndefined()
      expect(yield* drain).toBe(1)
      const context = yield* loadActiveContext(sql, posted.sessionId)
      expect(context.map((row) => [row.message_id, row.role, row.content, row.post])).toEqual([
        [
          posted.messageId,
          ROLE.assistant,
          "The bank wrote back.",
          { automation_id: automationId, run_id: "run-1" }
        ]
      ])
      const chat = yield* sql<{ readonly has_unread: number; readonly space_id: string }>`
        SELECT has_unread, space_id FROM sessions WHERE session_id = ${posted.sessionId}`
      expect(chat).toEqual([{ has_unread: 1, space_id: taxes.space_id }])
      expect(yield* sql`SELECT 1 FROM chat_runs`).toEqual([])
      const notices = yield* recentNotices(sql, { since: AT, limit: 10 })
      expect(notices).toMatchObject([
        {
          key: posted.messageId,
          record: "entity",
          status: "posted",
          shown: true,
          title: "Taxes",
          text: "The bank wrote back.",
          chatSessionId: posted.sessionId
        }
      ])
      const postedRecord = {
        kind: "entity",
        key: "k",
        status: "posted",
        shown: true,
        unread: true
      } as const
      expect(noticeTier(postedRecord)).toBe("needs_you")
      expect(notifyOwner({ record: postedRecord, level: "needs_you", inFront: false })).toBe(true)
      expect(notifyOwner({ record: postedRecord, level: "everything", inFront: false })).toBe(true)
      expect(yield* drain).toBe(0)
    })
  )
})

it("no Space, an unknown Space or an archived Space posts in Main; the same attempt posts once", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, main, post, drain } = yield* setup
      const gone = yield* spaces.create({ name: "Gone", instructions: { kind: "unwritten" } })
      yield* spaces.archive(gone.space_id)
      const places = [
        yield* post(1),
        yield* post(2, { spaceId: "no-such-space" }),
        yield* post(3, { spaceId: gone.space_id })
      ]
      const mainChat = yield* sql<{ readonly session_id: string }>`
        SELECT session_id FROM space_conversations WHERE space_id = ${main.space_id}`
      expect(new Set(places.map((place) => place.sessionId))).toEqual(
        new Set(mainChat.map((row) => row.session_id))
      )
      expect(yield* post(1, { spaceId: gone.space_id, text: "Again" })).toEqual(places[0])
      expect((yield* drain) + (yield* drain) + (yield* drain)).toBe(3)
      expect(yield* post(1, { text: "After delivery" })).toEqual(places[0])
      expect(yield* sql`SELECT 1 FROM automation_deliveries`).toHaveLength(3)
    })
  )
})

it("a later event of a thread lands under the first post, in its chat, whatever Space was named", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, thread, post, drain, message } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const travel = yield* spaces.create({ name: "Travel", instructions: { kind: "unwritten" } })
      yield* thread("mail-1", "t1")
      yield* thread("mail-2", "t1")
      yield* thread("other-account", "t1", "work@example.com")
      const first = yield* post(1, { spaceId: taxes.space_id, itemIds: ["mail-1"] })
      const second = yield* post(2, { spaceId: travel.space_id, itemIds: ["mail-2"] })
      expect(second.sessionId).toBe(first.sessionId)
      expect(
        yield* sql`SELECT 1 FROM space_conversations WHERE space_id = ${travel.space_id}`
      ).toEqual([])
      expect(yield* drain).toBe(1)
      expect(yield* drain).toBe(1)
      expect((yield* message(second.sessionId, second.messageId))?.replyTo).toEqual({
        messageId: first.messageId,
        role: ROLE.assistant,
        content: "Post 1"
      })
      yield* sql`UPDATE event_threads SET updated_at = '2026-01-01T00:00:00.000Z'
        WHERE message_id = ${first.messageId}`
      yield* thread("mail-4", "t2")
      yield* thread("mail-5", "t3")
      yield* thread("mail-6", "t2")
      yield* thread("mail-7", "t3")
      const older = yield* post(5, { spaceId: taxes.space_id, itemIds: ["mail-4"] })
      const newer = yield* post(6, { spaceId: taxes.space_id, itemIds: ["mail-5"] })
      expect(yield* drain).toBe(1)
      expect(yield* drain).toBe(1)
      yield* sql`UPDATE event_threads SET updated_at = '2026-01-01T00:00:00.000Z'
        WHERE message_id = ${older.messageId}`
      const joined = yield* post(7, { spaceId: taxes.space_id, itemIds: ["mail-6", "mail-7"] })
      expect(yield* drain).toBe(1)
      expect((yield* message(joined.sessionId, joined.messageId))?.replyTo?.messageId).toBe(
        newer.messageId
      )
      const elsewhere = yield* post(3, { spaceId: travel.space_id, itemIds: ["other-account"] })
      expect(elsewhere.sessionId).not.toBe(first.sessionId)
      yield* drain
      expect((yield* message(elsewhere.sessionId, elsewhere.messageId))?.replyTo).toBeUndefined()
    })
  )
})

it("a thread whose chat was archived maps to the new post", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, thread, post, drain, message } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      yield* thread("mail-1", "t1")
      yield* thread("mail-2", "t1")
      yield* thread("mail-3", "t1")
      const first = yield* post(1, { spaceId: taxes.space_id, itemIds: ["mail-1"] })
      yield* drain
      yield* spaces.archive(taxes.space_id)
      const second = yield* post(2, { itemIds: ["mail-2"] })
      expect(second.sessionId).not.toBe(first.sessionId)
      yield* drain
      expect((yield* message(second.sessionId, second.messageId))?.replyTo).toBeUndefined()
      const third = yield* post(3, { itemIds: ["mail-3"] })
      yield* drain
      expect((yield* message(third.sessionId, third.messageId))?.replyTo).toMatchObject({
        messageId: second.messageId
      })
      expect(yield* sql`SELECT message_id FROM event_threads WHERE thread_key = 't1'`).toEqual([
        { message_id: second.messageId }
      ])
    })
  )
})

it("a post whose earlier message was cleared away is delivered without the quote", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { thread, post, drain, message } = yield* setup
      const sessions = yield* SessionStore
      yield* thread("mail-1", "t1")
      yield* thread("mail-2", "t1")
      const first = yield* post(1, { itemIds: ["mail-1"] })
      const second = yield* post(2, { itemIds: ["mail-2"] })
      expect(yield* drain).toBe(1)
      yield* sessions.clear(first.sessionId)
      expect(yield* drain).toBe(1)
      const delivered = yield* message(second.sessionId, second.messageId)
      expect(delivered).toMatchObject({ role: ROLE.assistant, content: "Post 2" })
      expect(delivered?.replyTo).toBeUndefined()
      const travel = yield* (yield* SpaceStore).create({
        name: "Travel",
        instructions: { kind: "unwritten" }
      })
      yield* thread("mail-3", "t1")
      const third = yield* post(3, { itemIds: ["mail-3"], spaceId: travel.space_id })
      expect(third.sessionId).toBe(second.sessionId)
      yield* drain
      expect((yield* message(third.sessionId, third.messageId))?.replyTo).toMatchObject({
        messageId: second.messageId
      })
    })
  )
})

it("a post waits while its chat has a turn open, with no failed attempt, and comes with its notice and Task", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, main, post, drain, message } = yield* setup
      const chat = yield* ChatWriteStore
      const work = yield* WorkStore
      yield* spaces.update(main.space_id, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
      })
      const posted = yield* post(1, {
        task: { title: "Pay the bill", brief: "Pay it before Friday." }
      })
      const started = yield* chat.start({
        sessionId: posted.sessionId,
        clientId: "busy",
        requestHash: "busy",
        assistantMessageId: "busy-answer",
        message: {
          message_id: "busy",
          client_id: "busy",
          role: ROLE.user,
          content: "Working",
          created_at: AT
        }
      })
      if (started._tag !== "Started") return yield* Effect.die("chat run did not start")
      expect(yield* drain).toBe(0)
      expect(yield* (yield* PostStore).deliver({ deliveryId: postDeliveryId(1), attempt: 0 })).toBe(
        false
      )
      expect(yield* message(posted.sessionId, posted.messageId)).toBeUndefined()
      expect(yield* recentNotices(sql, { since: AT, limit: 10 })).toEqual([])
      expect(
        (yield* work.page({
          scope: { kind: "space", space_id: main.space_id },
          start: { kind: "first" },
          limit: 50
        })).items
      ).toEqual([])
      yield* sql`UPDATE chat_runs SET status = 'completed', ended_at = updated_at
        WHERE run_id = ${started.runId}`
      expect(yield* drain).toBe(1)
      expect(yield* recentNotices(sql, { since: AT, limit: 10 })).toHaveLength(1)
      const page = yield* work.page({
        scope: { kind: "space", space_id: main.space_id },
        start: { kind: "first" },
        limit: 50
      })
      expect(page.items).toMatchObject([
        { text: "Pay the bill", body: "Pay it before Friday.", owner: "worker" }
      ])
      expect(page.events.filter((event) => event.event_type === "created")).toMatchObject([
        { run_ref: "run-1" }
      ])
    })
  )
})

it("an undecodable post and one whose chat was archived are withdrawn, and the work outbox never takes a post", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain, delivery } = yield* setup
      const work = yield* WorkStore
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      yield* post(1)
      yield* post(2, { spaceId: taxes.space_id })
      expect(yield* work.pendingDeliveries()).toEqual([])
      yield* sql`UPDATE automation_deliveries SET payload = json_set(payload, '$.text', 42)
        WHERE delivery_id = ${postDeliveryId(1)}`
      yield* spaces.archive(taxes.space_id)
      expect(yield* drain).toBe(0)
      expect(yield* delivery(1)).toEqual({
        status: "discarded",
        attempt_count: 0,
        reason: "undecodable"
      })
      expect(yield* delivery(2)).toEqual({
        status: "discarded",
        attempt_count: 0,
        reason: "destination_archived"
      })
      expect(yield* (yield* PostStore).pendingDeliveries()).toEqual([])
    })
  )
})

it("a quote keeps only the quoted message's text, never its image data", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, thread, post, drain, message } = yield* setup
      yield* thread("mail-a", "t1")
      yield* thread("mail-b", "t1")
      const first = yield* post(1, { itemIds: ["mail-a"] })
      yield* drain
      const content = [
        { type: "text", text: "Pay this bill" },
        { type: "image", media_type: "image/png", data: "A".repeat(200_000) }
      ]
      yield* sql`UPDATE session_messages SET message_json = json_set(message_json, '$.content',
        json(${JSON.stringify(content)}))
        WHERE session_id = ${first.sessionId} AND message_id = ${first.messageId}`
      const second = yield* post(2, { itemIds: ["mail-b"] })
      yield* drain
      const withText = yield* message(second.sessionId, second.messageId)
      expect(withText?.replyTo).toMatchObject({ role: ROLE.assistant, content: "Pay this bill" })
      expect(JSON.stringify(withText)).not.toContain("AAAA")
    })
  )
})

it("a quote of a picture-only message is left out of the post", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, thread, post, drain, message } = yield* setup
      yield* thread("mail-a", "t1")
      yield* thread("mail-b", "t1")
      const first = yield* post(1, { itemIds: ["mail-a"] })
      yield* drain
      yield* sql`UPDATE session_messages SET message_json = json_set(message_json, '$.content',
        json(${JSON.stringify([{ type: "image", media_type: "image/png", data: "AAAA" }])}))
        WHERE session_id = ${first.sessionId} AND message_id = ${first.messageId}`
      const second = yield* post(2, { itemIds: ["mail-b"] })
      yield* drain
      const delivered = yield* message(second.sessionId, second.messageId)
      expect(delivered).toMatchObject({ role: ROLE.assistant, content: "Post 2" })
      expect(delivered?.replyTo).toBeUndefined()
    })
  )
})

it("a Task title on two lines is refused before the post is queued", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, post } = yield* setup
      const refused = yield* post(1, { task: { title: "Pay\nthe bill", brief: "Pay it." } }).pipe(
        Effect.flip
      )
      expect(refused).toMatchObject({ reason: "invalid" })
      expect(yield* sql`SELECT 1 FROM automation_deliveries`).toEqual([])
    })
  )
})

it("a reply waits for the reply queued before it, even while that one is retried later", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { thread, post, drain, delivery, posts } = yield* setup
      yield* thread("mail-1", "t1")
      yield* thread("mail-2", "t1")
      yield* thread("mail-3", "t1")
      yield* post(1, { itemIds: ["mail-1"] })
      yield* drain
      yield* post(2, { itemIds: ["mail-2"] })
      yield* post(3, { itemIds: ["mail-3"] })
      yield* posts.defer({ deliveryId: postDeliveryId(2), attempt: 0 }, "failed once")
      expect(yield* drain).toBe(0)
      expect(yield* delivery(3)).toMatchObject({ status: "pending" })
    })
  )
})

it("a Task created from a connection_item surfaces its title, source, sender, and GitHub link", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, main, post, drain } = yield* setup
      const work = yield* WorkStore
      yield* spaces.update(main.space_id, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
      })
      yield* sql`INSERT INTO connection_items (
          item_id, source, account, external_id, thread_key, title, sender,
          received_at, snippet, fetched_at, detail
        ) VALUES (
          'gh-1', 'github', 'octocat', 'ext-gh-1', 'acme/arden#42',
          'Fix flaky mobile build', 'octocat', ${AT}, 'Build failed on iOS', ${AT}, '{}'
        )`
      yield* sql`INSERT INTO connection_item_threads (item_id, source, account, thread_key)
        VALUES ('gh-1', 'github', 'octocat', 'acme/arden#42')`
      const posted = yield* post(1, {
        itemIds: ["gh-1"],
        task: { title: "Check mobile build failure", brief: "Inspect the PR check output." }
      })
      expect(yield* drain).toBe(1)
      const raw = yield* work.page({
        scope: { kind: "space", space_id: main.space_id },
        start: { kind: "first" },
        limit: 50
      })
      const page = publicPage(raw)
      expect(page.items).toHaveLength(1)
      expect(page.items[0]?.sources).toEqual([
        {
          kind: "chat",
          session_id: posted.sessionId,
          turn: { kind: "turn", turn_id: posted.messageId },
          revision: { kind: "recorded", revision: posted.messageId }
        },
        {
          kind: "connection_item",
          item_id: "gh-1",
          revision: "gh-1",
          item: {
            kind: "recorded",
            source: "github",
            title: "Fix flaky mobile build",
            sender: { kind: "named", name: "octocat" },
            link: { kind: "linked", url: "https://github.com/acme/arden/issues/42" }
          }
        }
      ])
    })
  )
})

it("pre-upgrade single-post delivery ID is reused when a reclaimed occurrence supplies toolCallId", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const legacy = yield* post(1, { spaceId: taxes.space_id, text: "Pre-upgrade post." })
      expect(yield* drain).toBe(1)
      const reclaimed = yield* post(1, {
        spaceId: taxes.space_id,
        text: "Pre-upgrade post.",
        toolCallId: "call-0"
      })
      expect(reclaimed).toEqual(legacy)
      expect(yield* drain).toBe(0)
      expect(yield* sql`SELECT delivery_id FROM automation_deliveries`).toEqual([
        { delivery_id: postDeliveryId(1) }
      ])
    })
  )
})

it("rolls back post delivery atomically on Task storage error and retries cleanly once cleared", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain, posts, message } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      yield* spaces.update(taxes.space_id, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
      })
      const posted = yield* post(1, {
        spaceId: taxes.space_id,
        text: "Bank form needed.",
        task: { title: "Send bank form", brief: "Fill and return the bank form." }
      })
      yield* sql.unsafe(`CREATE TRIGGER fail_task_insert BEFORE INSERT ON space_tasks
        BEGIN SELECT RAISE(ABORT, 'simulated task storage failure'); END`)
      const failed = yield* posts
        .deliver({ deliveryId: postDeliveryId(1), attempt: 0 })
        .pipe(Effect.flip)
      expect(failed).toMatchObject({ reason: "storage" })
      expect(yield* message(posted.sessionId, posted.messageId)).toBeUndefined()
      expect(
        yield* sql<{ readonly status: string }>`
          SELECT status FROM automation_deliveries WHERE delivery_id = ${postDeliveryId(1)}`
      ).toEqual([{ status: "pending" }])
      expect(yield* sql`SELECT item_id FROM space_tasks`).toEqual([])

      yield* sql.unsafe("DROP TRIGGER fail_task_insert")
      expect(yield* drain).toBe(1)
      expect(yield* message(posted.sessionId, posted.messageId)).toMatchObject({
        content: "Bank form needed."
      })
      expect(
        yield* sql<{ readonly text: string }>`
          SELECT text FROM space_tasks WHERE space_id = ${taxes.space_id}`
      ).toEqual([{ text: "Send bank form" }])
    })
  )
})

it("still delivers the post when a stored task draft fails validation instead of head-of-line blocking", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain, message } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const posted = yield* post(1, {
        spaceId: taxes.space_id,
        text: "Corrupt draft test.",
        task: { title: "Valid title", brief: "Valid brief." }
      })
      const invalidItemIds = JSON.stringify(["x".repeat(4097)])
      yield* sql`UPDATE automation_deliveries
        SET payload = json_set(payload, '$.itemIds', json(${invalidItemIds}))
        WHERE delivery_id = ${postDeliveryId(1)}`
      expect(yield* drain).toBe(1)
      expect(yield* message(posted.sessionId, posted.messageId)).toMatchObject({
        content: "Corrupt draft test."
      })
      expect(
        yield* sql<{ readonly status: string }>`
          SELECT status FROM automation_deliveries WHERE delivery_id = ${postDeliveryId(1)}`
      ).toEqual([{ status: "delivered" }])
      expect(yield* sql`SELECT item_id FROM space_tasks`).toEqual([])
    })
  )
})
