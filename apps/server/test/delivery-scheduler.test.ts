import { Deferred, Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { CommunicationDeliveryRuntime } from "../src/continuity/delivery-runtime.js"
import { enqueueRunDelivery } from "../src/persistence/sqlite/work-records.js"
import { makeWriter } from "../src/persistence/sqlite/deps.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import {
  DELIVERY_OUTBOX,
  DeliveryScheduler,
  deliverySchedulerLayer,
  makeDeliveryScheduler
} from "../src/runtime/delivery-scheduler.js"
import type { Outbox } from "../src/runtime/outbox.js"
import { setup as setupPostDelivery } from "./post-delivery-kit.js"
import { sqlitePersistenceLayer, withTempDatabaseFile } from "./fixtures/temp-database.js"
import { SqliteClient } from "@effect/sql-sqlite-node"

describe("DeliveryScheduler", () => {
  it("drains an enqueued row while idle in under 100ms via notify without waiting for the 30s sweep", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeDeliveryScheduler
          const startupDone = yield* Deferred.make<void>()
          const drained = yield* Deferred.make<number>()
          const items: Array<string> = []
          const delivered: Array<string> = []
          let passes = 0

          const outbox: Outbox<string, never, never> = {
            name: DELIVERY_OUTBOX.workArrivals,
            pending: Effect.sync(() => {
              passes += 1
              return items.splice(0, items.length)
            }).pipe(Effect.tap(() => Deferred.succeed(startupDone, undefined))),
            deliver: (row) =>
              Effect.sync(() => {
                delivered.push(row)
                return true
              }).pipe(Effect.tap(() => Deferred.succeed(drained, Date.now()))),
            defer: () => Effect.void,
            nextAttemptAt: () => Effect.succeed(undefined)
          }

          yield* scheduler.register(DELIVERY_OUTBOX.workArrivals, outbox, {
            safetyIntervalMs: 30_000
          })

          yield* Deferred.await(startupDone)
          yield* Effect.sleep("20 millis")
          expect(passes).toBe(1)

          const enqueuedAt = Date.now()
          items.push("row-1")
          yield* scheduler.notify(DELIVERY_OUTBOX.workArrivals)

          const drainedAt = yield* Deferred.await(drained)
          expect(drainedAt - enqueuedAt).toBeLessThan(100)
          expect(delivered).toEqual(["row-1"])
        })
      )
    )
  })

  it("coalesces burst notify calls during an active drain into one follow-up pass, not one per notify", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeDeliveryScheduler
          const firstStarted = yield* Deferred.make<void>()
          const releaseFirst = yield* Deferred.make<void>()
          const secondDone = yield* Deferred.make<void>()
          const items: Array<string> = ["initial"]
          const delivered: Array<string> = []
          let pendingCalls = 0

          const outbox: Outbox<string, never, never> = {
            name: DELIVERY_OUTBOX.posts,
            pending: Effect.sync(() => {
              pendingCalls += 1
              return items.splice(0, items.length)
            }),
            deliver: (row) =>
              Effect.gen(function* () {
                if (row === "initial") {
                  yield* Deferred.succeed(firstStarted, undefined)
                  yield* Deferred.await(releaseFirst)
                }
                delivered.push(row)
                if (row === "burst-2") {
                  yield* Deferred.succeed(secondDone, undefined)
                }
                return true
              }),
            defer: () => Effect.void,
            nextAttemptAt: () => Effect.succeed(undefined)
          }

          yield* scheduler.register(DELIVERY_OUTBOX.posts, outbox, { safetyIntervalMs: 30_000 })
          yield* Deferred.await(firstStarted)

          items.push("burst-1", "burst-2")
          for (let index = 0; index < 15; index += 1) {
            yield* scheduler.notify(DELIVERY_OUTBOX.posts)
          }

          yield* Deferred.succeed(releaseFirst, undefined)
          yield* Deferred.await(secondDone)
          yield* Effect.sleep("30 millis")

          expect(delivered).toEqual(["initial", "burst-1", "burst-2"])
          expect(pendingCalls).toBe(4)
        })
      )
    )
  })

  it("still drains a row on the safety sweep when notify is missed", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeDeliveryScheduler
          const startupDone = yield* Deferred.make<void>()
          const drained = yield* Deferred.make<void>()
          const items: Array<string> = []
          const delivered: Array<string> = []

          const outbox: Outbox<string, never, never> = {
            name: DELIVERY_OUTBOX.communication,
            pending: Effect.sync(() => items.splice(0, items.length)).pipe(
              Effect.tap(() => Deferred.succeed(startupDone, undefined))
            ),
            deliver: (row) =>
              Effect.sync(() => {
                delivered.push(row)
                return true
              }).pipe(Effect.tap(() => Deferred.succeed(drained, undefined))),
            defer: () => Effect.void,
            nextAttemptAt: () => Effect.succeed(undefined)
          }

          yield* scheduler.register(DELIVERY_OUTBOX.communication, outbox, {
            safetyIntervalMs: 120
          })

          yield* Deferred.await(startupDone)
          items.push("missed-notify")

          yield* Deferred.await(drained)
          expect(delivered).toEqual(["missed-notify"])
        })
      )
    )
  })

  it("keeps draining while a pass delivers, without waiting for a notify or the sweep", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeDeliveryScheduler
          const allDone = yield* Deferred.make<void>()
          const queue = ["post-1", "post-2", "post-3"]
          const delivered: Array<string> = []

          const outbox: Outbox<string, never, never> = {
            name: DELIVERY_OUTBOX.posts,
            pending: Effect.sync(() => queue.slice(0, 1)),
            deliver: (row) =>
              Effect.sync(() => {
                queue.shift()
                delivered.push(row)
                return true
              }).pipe(
                Effect.tap(() =>
                  delivered.length === 3 ? Deferred.succeed(allDone, undefined) : Effect.void
                )
              ),
            defer: () => Effect.void,
            nextAttemptAt: () => Effect.succeed(undefined)
          }

          yield* scheduler.register(DELIVERY_OUTBOX.posts, outbox, { safetyIntervalMs: 30_000 })
          yield* Deferred.await(allDone).pipe(Effect.timeout("1 second"))
          expect(delivered).toEqual(["post-1", "post-2", "post-3"])
        })
      )
    )
  })

  it("runs the next pass at the due time a pass reports, not on the 30s sweep", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeDeliveryScheduler
          const retried = yield* Deferred.make<number>()
          let passes = 0
          let firstEndedAt = 0

          yield* scheduler.registerTask(
            DELIVERY_OUTBOX.revokedRuns,
            DELIVERY_OUTBOX.revokedRuns,
            Effect.gen(function* () {
              passes += 1
              if (passes === 1) {
                firstEndedAt = Date.now()
                return firstEndedAt + 80
              }
              yield* Deferred.succeed(retried, Date.now())
              return undefined
            }),
            { safetyIntervalMs: 30_000 }
          )

          const ranAt = yield* Deferred.await(retried)
          expect(ranAt - firstEndedAt).toBeGreaterThanOrEqual(60)
          expect(ranAt - firstEndedAt).toBeLessThan(1_000)
        })
      )
    )
  })

  it("wakes a registered outbox at the next attempt time its store reports", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeDeliveryScheduler
          const delivered = yield* Deferred.make<number>()
          const deferredAt = Date.now()
          let dueAt: number | undefined = deferredAt + 80

          const outbox: Outbox<string, never, never> = {
            name: DELIVERY_OUTBOX.workArrivals,
            pending: Effect.sync(() =>
              dueAt !== undefined && Date.now() >= dueAt ? ["retry"] : []
            ),
            deliver: () =>
              Effect.sync(() => {
                dueAt = undefined
                return true
              }).pipe(Effect.tap(() => Deferred.succeed(delivered, Date.now()))),
            defer: () => Effect.void,
            nextAttemptAt: () => Effect.sync(() => dueAt)
          }

          yield* scheduler.register(DELIVERY_OUTBOX.workArrivals, outbox, {
            safetyIntervalMs: 30_000
          })

          const ranAt = yield* Deferred.await(delivered)
          expect(ranAt - deferredAt).toBeGreaterThanOrEqual(60)
          expect(ranAt - deferredAt).toBeLessThan(1_000)
        })
      )
    )
  })

  it("drains a real SQLite post immediately via PostStore post-commit notify", async () => {
    await withTempDatabaseFile(async (filename) => {
      const storage = sqlitePersistenceLayer({ dataDir: null, filename }).pipe(
        Layer.provide(PersistenceWriteQueue.layer)
      )
      const runtime = CommunicationDeliveryRuntime.pipe(Layer.provide(storage))
      const testLayer = Layer.mergeAll(storage, runtime, SqliteClient.layer({ filename })).pipe(
        Layer.provideMerge(deliverySchedulerLayer)
      )

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const kit = yield* setupPostDelivery
            yield* Effect.sleep("30 millis")

            const postedAt = Date.now()
            const posted = yield* kit.post(1, { text: "Event-driven delivery" })

            let deliveredAt: number | undefined
            for (let attempt = 0; attempt < 50; attempt += 1) {
              const row = yield* kit.delivery(1)
              if (row?.status === "delivered") {
                deliveredAt = Date.now()
                break
              }
              yield* Effect.sleep("10 millis")
            }

            expect(deliveredAt).toBeDefined()
            expect((deliveredAt ?? Infinity) - postedAt).toBeLessThan(500)
            expect(yield* kit.message(posted.sessionId, posted.messageId)).toMatchObject({
              content: "Event-driven delivery"
            })
          }).pipe(Effect.provide(testLayer))
        )
      )
    })
  })

  it("fires post-commit notify only when the SQLite transaction commits, not on rollback", async () => {
    await withTempDatabaseFile(async (filename) => {
      const notifications: Array<string> = []
      const spyLayer = Layer.effect(
        DeliveryScheduler,
        Effect.map(makeDeliveryScheduler, (base) => ({
          ...base,
          notify: (key) =>
            Effect.sync(() => {
              notifications.push(key)
            }).pipe(Effect.andThen(base.notify(key)))
        }))
      )
      const storage = sqlitePersistenceLayer({ dataDir: null, filename }).pipe(
        Layer.provide(PersistenceWriteQueue.layer)
      )
      const testLayer = Layer.mergeAll(
        storage,
        PersistenceWriteQueue.layer,
        SqliteClient.layer({ filename })
      ).pipe(Layer.provideMerge(spyLayer))

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            const queue = yield* PersistenceWriteQueue
            const writer = makeWriter({ sql, reader: sql, queue })

            const payload = {
              kind: "connection" as const,
              sessionId: "session-1",
              connection: {
                kind: "tool" as const,
                tool: "mail_send",
                label: "Mail"
              }
            }

            const rollback = yield* Effect.exit(
              writer.transact(
                Effect.gen(function* () {
                  yield* enqueueRunDelivery({
                    sql,
                    eventId: "rollback-test",
                    subject: "Rollback",
                    body: "Should not notify",
                    payload,
                    now: "2026-11-26T00:00:00.000Z"
                  })
                  return yield* Effect.fail("abort-tx")
                })
              )
            )
            expect(rollback._tag).toBe("Failure")
            expect(notifications).toEqual([])

            yield* writer.transact(
              enqueueRunDelivery({
                sql,
                eventId: "commit-test",
                subject: "Commit",
                body: "Should notify",
                payload,
                now: "2026-11-26T00:00:00.000Z"
              })
            )
            expect(notifications).toEqual([DELIVERY_OUTBOX.workArrivals])
          }).pipe(Effect.provide(testLayer))
        )
      )
    })
  })
})
