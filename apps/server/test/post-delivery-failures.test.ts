import { SPACE_CHANGE, SPACE_EXPECTED, SPACE_PROACTIVITY } from "@arden-hq/protocol/spaces"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { postDeliveryId } from "../src/persistence/sqlite/run-post.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { AT, automationId, setup } from "./post-delivery-kit.js"

it("a post that keeps failing is set aside and stops holding its chat", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { post, drain, delivery, posts } = yield* setup
      yield* post(1)
      yield* post(2)
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if ((yield* delivery(1))?.status === "discarded") break
        yield* posts.defer({ deliveryId: postDeliveryId(1), attempt }, "failed")
      }
      expect(yield* delivery(1)).toMatchObject({ status: "discarded", reason: "undeliverable" })
      expect(yield* drain).toBe(1)
      expect(yield* delivery(2)).toMatchObject({ status: "delivered" })
    })
  )
})

it("a run whose lease is no longer current posts nothing", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, post, posts, leaseOf } = yield* setup
      yield* post(1)
      const lease = yield* leaseOf(2)
      yield* sql`UPDATE automation_event_queue SET lease_expires_at = ${AT}`
      const refused = yield* posts
        .post({
          automationId,
          attemptId: 2,
          lease,
          runId: "run-2",
          spaceId: undefined,
          text: "Late",
          task: undefined,
          itemIds: []
        })
        .pipe(Effect.flip)
      expect(refused).toMatchObject({ reason: "conflict" })
      expect(yield* post(1)).toMatchObject({ messageId: expect.stringMatching(/^post:/) })
      expect(yield* sql`SELECT delivery_id FROM automation_deliveries`).toEqual([
        { delivery_id: postDeliveryId(1) }
      ])
    })
  )
})

it("a run whose Automation was paused after its chat ended posts nothing", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, posts, leaseOf } = yield* setup
      const lease = yield* leaseOf(1)
      yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = ${automationId}`
      const refused = yield* posts
        .post({
          automationId,
          attemptId: 1,
          lease,
          runId: "run-1",
          spaceId: undefined,
          text: "After the pause",
          task: undefined,
          itemIds: []
        })
        .pipe(Effect.flip)
      expect(refused).toMatchObject({ reason: "conflict" })
      expect(yield* sql`SELECT 1 FROM automation_deliveries`).toEqual([])
    })
  )
})

it("a post to a Space whose inference is off arrives without its Task", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain, message } = yield* setup
      const quiet = yield* spaces.create({ name: "Quiet", instructions: { kind: "unwritten" } })
      yield* spaces.update(quiet.space_id, {
        expected: { kind: SPACE_EXPECTED.at, updated_at: quiet.updated_at },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.notify }]
      })
      const posted = yield* post(1, {
        spaceId: quiet.space_id,
        text: "The bank wrote back.",
        task: { title: "Answer the bank", brief: "Answer the bank's letter." }
      })
      expect(yield* drain).toBe(1)
      expect(yield* message(posted.sessionId, posted.messageId)).toMatchObject({
        content: "The bank wrote back."
      })
      expect(yield* sql`SELECT 1 FROM space_tasks`).toEqual([])
    })
  )
})

it("a thread counts as owned for its sent mail only while its post is live, like a thread hit", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { thread, post, drain, spaces } = yield* setup
      const items = yield* ConnectionItemStore
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const owned = () =>
        items.threadOwned({ source: "gmail", account: "me@example.com", threadKey: "t-1" })
      const before = yield* owned()
      yield* thread("item-1", "t-1")
      yield* post(1, { itemIds: ["item-1"], spaceId: taxes.space_id })
      const pending = yield* owned()
      yield* drain
      const delivered = yield* owned()
      yield* spaces.archive(taxes.space_id)
      const archived = yield* owned()
      expect({ before, pending, delivered, archived }).toEqual({
        before: false,
        pending: true,
        delivered: true,
        archived: false
      })
    })
  )
})

it("a transient Task storage failure rolls back delivery so retry delivers both message and Task atomically", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain, message, delivery } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      yield* spaces.update(taxes.space_id, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
      })
      yield* sql`CREATE TRIGGER fail_task_insert BEFORE INSERT ON space_tasks
        BEGIN SELECT RAISE(ABORT, 'simulated task failure'); END`
      const first = yield* post(1, {
        spaceId: taxes.space_id,
        text: "First update.",
        task: { title: "Will retry", brief: "Simulated transient DB failure during Task creation." }
      })
      const second = yield* post(2, {
        spaceId: taxes.space_id,
        text: "Second update."
      })
      const failed = yield* Effect.exit(drain)
      expect(failed._tag).toBe("Failure")
      expect(yield* delivery(1)).toMatchObject({ status: "pending" })
      expect(yield* message(first.sessionId, first.messageId)).toBeUndefined()
      expect(yield* sql`SELECT 1 FROM space_tasks WHERE space_id = ${taxes.space_id}`).toEqual([])

      yield* sql`DROP TRIGGER fail_task_insert`
      expect(yield* drain).toBe(1)
      expect(yield* delivery(1)).toMatchObject({ status: "delivered" })
      expect(yield* message(first.sessionId, first.messageId)).toMatchObject({
        content: "First update."
      })
      expect(
        yield* sql<{
          readonly text: string
        }>`SELECT text FROM space_tasks WHERE space_id = ${taxes.space_id}`
      ).toEqual([{ text: "Will retry" }])
      expect(yield* drain).toBe(1)
      expect(yield* delivery(2)).toMatchObject({ status: "delivered" })
      expect(yield* message(second.sessionId, second.messageId)).toMatchObject({
        content: "Second update."
      })
    })
  )
})

it("a queued post is withdrawn without delivering if Events was disabled before delivery", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain, message, delivery } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const queued = yield* post(1, { spaceId: taxes.space_id, text: "Queued before disable." })
      yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = ${automationId}`
      expect(yield* drain).toBe(0)
      expect(yield* delivery(1)).toEqual({
        status: "discarded",
        attempt_count: 0,
        reason: "automation_paused"
      })
      expect(yield* message(queued.sessionId, queued.messageId)).toBeUndefined()
    })
  )
})
