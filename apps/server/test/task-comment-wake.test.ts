import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { afterAll, beforeAll, expect, it, vi } from "vitest"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { taskJobId } from "../src/persistence/space-job-id.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { recoveredSqlitePersistenceLayer } from "../src/runtime/persistence-layer.js"

const HOUR = 60 * 60_000
const NOW = Date.parse("2026-10-02T00:00:00.000Z")

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
})

afterAll(() => {
  vi.useRealTimers()
})

it("a user note wakes a waiting worker Task immediately and leaves held or finished Tasks alone", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-task-comment-wake-"))
  const filename = join(directory, "arden.db")
  const storage = recoveredSqlitePersistenceLayer({ dataDir: null, filename }).pipe(
    Layer.provide(PersistenceWriteQueue.layer)
  )
  try {
    const futureWake = new Date(NOW + 12 * HOUR).toISOString()
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const spaces = yield* SpaceStore
        const work = yield* WorkStore
        const queue = yield* AutomationQueue
        const space = yield* spaces.create({
          name: "Research",
          instructions: { kind: "unwritten" }
        })
        const scope = { kind: "space", spaceId: space.space_id } as const

        const waiting = yield* work.create(scope, {
          key: "waiting-task",
          text: "Check supplier quote"
        })
        yield* work.update({ kind: "key", scope, key: waiting.stable_key }, waiting.updated_at, {
          next_attempt_at: futureWake
        })

        const held = yield* work.create(scope, {
          key: "held-task",
          text: "Draft contract"
        })
        yield* work.update({ kind: "key", scope, key: held.stable_key }, held.updated_at, {
          blocked: true,
          waiting_on: "you"
        })

        const done = yield* work.create(scope, { key: "done-task", text: "Send summary" })
        yield* work.update({ kind: "key", scope, key: done.stable_key }, done.updated_at, {
          status: "done"
        })

        yield* Effect.promise(async () =>
          queue.jobs.claim({
            workerId: "drain-initial",
            now: NOW,
            limit: 10,
            leaseDurationMs: 30_000
          })
        )

        const claimedBefore = yield* Effect.promise(async () =>
          queue.jobs.claim({
            workerId: "before",
            now: NOW,
            limit: 10,
            leaseDurationMs: 30_000
          })
        )

        yield* work.comment(
          { kind: "key", scope, key: waiting.stable_key },
          { body: "Ask about expedited shipping too" }
        )
        yield* work.comment(
          { kind: "key", scope, key: held.stable_key },
          { body: "Keep this paused until Monday" }
        )
        yield* work.comment(
          { kind: "key", scope, key: done.stable_key },
          { body: "Saved for reference" }
        )

        const claimedAfter = yield* Effect.promise(async () =>
          queue.jobs.claim({
            workerId: "after",
            now: NOW,
            limit: 10,
            leaseDurationMs: 30_000
          })
        )

        return {
          waitingId: taskJobId(waiting.item_id),
          heldId: taskJobId(held.item_id),
          doneId: taskJobId(done.item_id),
          beforeIds: claimedBefore.map((lease) => lease.payload.automationId),
          afterIds: claimedAfter.map((lease) => lease.payload.automationId)
        }
      }).pipe(Effect.provide(storage))
    )

    expect(result.beforeIds).toEqual([])
    expect(result.afterIds).toEqual([result.waitingId])
    expect(result.afterIds).not.toContain(result.heldId)
    expect(result.afterIds).not.toContain(result.doneId)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
