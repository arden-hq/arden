import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Stream } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { triggerFeedRecord } from "../src/automations/runner.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { AutomationTriggers, TRIGGER_FEED_KIND } from "../src/persistence/automations/triggers.js"
import { LIFECYCLE_DELIVERY, SessionLifecycleEvents } from "../src/persistence/sessions/events.js"
import { SessionReadState } from "../src/persistence/sessions/read-state.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { appendMessagesInTransaction } from "../src/persistence/sqlite/chat-transcript.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { makeUnitOfWork, UnitOfWork } from "../src/persistence/unit-of-work.js"
import { iso } from "../src/runtime/clock.js"
import { eventTrigger, newAutomation, sentenceTrigger } from "./fixtures/automation-input.js"
import { claimAll } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const TEN_MINUTES_MS = 10 * 60_000

describe("chat.quiet debounce and multi-trigger arming", () => {
  it("pushes dueAt forward on ongoing session_activity with unchanged last.seq and still dedupes after completion", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const queue = yield* AutomationQueue
        const sessions = yield* SessionStore

        const auto = yield* catalog.create(
          newAutomation({
            name: "Quiet watcher",
            prompt: "Reflect on the quiet chat",
            history: "fresh",
            triggers: [eventTrigger("chat.quiet")],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const chat = yield* sessions.create({ name: "Project chat" })
        const t0 = Date.parse("2026-11-20T12:00:00.000Z")
        yield* appendMessagesInTransaction(
          sql,
          chat.sessionId,
          [
            {
              message_id: "m1",
              client_id: "c1",
              role: ROLE.user,
              content: "Let us plan the launch.",
              created_at: iso(t0)
            }
          ],
          iso(t0),
          "start",
          "m1"
        )

        const cursor = yield* triggers.triggerCursor()
        let seq = cursor.head
        const nextSeq = () => {
          seq += 1
          return seq
        }
        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t0,
          kind: TRIGGER_FEED_KIND.inputCommitted,
          sessionId: chat.sessionId,
          journal: undefined
        })
        const firstDue = yield* sql<{ readonly next_attempt_at: string | null }>`
          SELECT next_attempt_at FROM automation_event_queue
          WHERE task_id = ${auto.task_id} AND source = 'event'`
        expect(firstDue).toEqual([{ next_attempt_at: iso(t0 + TEN_MINUTES_MS) }])

        const t4 = t0 + 4 * 60_000
        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t4,
          kind: TRIGGER_FEED_KIND.activity,
          sessionId: chat.sessionId,
          journal: undefined
        })
        const secondDue = yield* sql<{ readonly next_attempt_at: string | null }>`
          SELECT next_attempt_at FROM automation_event_queue
          WHERE task_id = ${auto.task_id} AND source = 'event'`
        expect(secondDue).toEqual([{ next_attempt_at: iso(t4 + TEN_MINUTES_MS) }])

        const t8 = t0 + 8 * 60_000
        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t8,
          kind: TRIGGER_FEED_KIND.activity,
          sessionId: chat.sessionId,
          journal: undefined
        })
        const thirdDue = yield* sql<{ readonly next_attempt_at: string | null }>`
          SELECT next_attempt_at FROM automation_event_queue
          WHERE task_id = ${auto.task_id} AND source = 'event'`
        expect(thirdDue).toEqual([{ next_attempt_at: iso(t8 + TEN_MINUTES_MS) }])

        expect(yield* claimAll("early", t0 + 11 * 60_000)).toEqual([])
        const claimed = yield* claimAll("due", t8 + TEN_MINUTES_MS + 1_000)
        expect(claimed).toHaveLength(1)
        const [lease] = claimed
        if (lease === undefined) return yield* Effect.die("expected chat.quiet lease")
        yield* Effect.promise(async () =>
          Promise.resolve(
            queue.jobs.complete({
              ...lease,
              completedAt: lease.expiresAt - 1_000,
              result: {
                status: "ended",
                outcome: "finished",
                result: "Done.",
                error: null,
                chatRunId: null,
                chatSessionId: null
              }
            })
          )
        )

        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t8 + 12 * 60_000,
          kind: TRIGGER_FEED_KIND.activity,
          sessionId: chat.sessionId,
          journal: undefined
        })
        expect(
          yield* sql`SELECT id FROM automation_event_queue WHERE task_id = ${auto.task_id}`
        ).toEqual([])

        const t25 = t0 + 25 * 60_000
        yield* appendMessagesInTransaction(
          sql,
          chat.sessionId,
          [
            {
              message_id: "m2",
              client_id: "c2",
              role: ROLE.user,
              content: "One more thing about the launch.",
              created_at: iso(t25)
            }
          ],
          iso(t25),
          "start",
          "m2"
        )
        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t25,
          kind: TRIGGER_FEED_KIND.inputCommitted,
          sessionId: chat.sessionId,
          journal: undefined
        })
        expect(
          yield* sql<{ readonly next_attempt_at: string | null }>`
            SELECT next_attempt_at FROM automation_event_queue
            WHERE task_id = ${auto.task_id} AND source = 'event'`
        ).toEqual([{ next_attempt_at: iso(t25 + TEN_MINUTES_MS) }])
      })
    )
  })

  it("evaluates all chat.quiet triggers on the same Automation without dropping subsequent ones", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const sessions = yield* SessionStore
        const spaces = yield* SpaceStore

        const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
        const travel = yield* spaces.create({ name: "Travel", instructions: { kind: "unwritten" } })
        const auto = yield* catalog.create(
          newAutomation({
            name: "Two spaces quiet watcher",
            prompt: "Follow up",
            history: "fresh",
            triggers: [
              {
                type: "event",
                event_type: "chat.quiet",
                run_only_if: { kind: "sentence", sentence: "Mentions tax forms." },
                condition: {
                  kind: "old",
                  condition: { kind: "compare", field: "chat.space", op: "eq", value: taxes.name }
                }
              },
              {
                type: "event",
                event_type: "chat.quiet",
                run_only_if: { kind: "sentence", sentence: "Mentions flight changes." },
                condition: {
                  kind: "old",
                  condition: { kind: "compare", field: "chat.space", op: "eq", value: travel.name }
                }
              }
            ],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const combinedAuto = yield* catalog.create(
          newAutomation({
            name: "Two rules quiet watcher",
            prompt: "Follow up",
            history: "fresh",
            triggers: [
              sentenceTrigger("chat.quiet", "Action item mentioned."),
              sentenceTrigger("chat.quiet", "Deadline mentioned.")
            ],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )

        const travelChat = yield* sessions.create({ name: "Trip", spaceId: travel.space_id })
        const t0 = Date.parse("2026-11-20T14:00:00.000Z")
        yield* appendMessagesInTransaction(
          sql,
          travelChat.sessionId,
          [
            {
              message_id: "tm1",
              client_id: "tc1",
              role: ROLE.user,
              content: "Flight moved to 7pm.",
              created_at: iso(t0)
            }
          ],
          iso(t0),
          "start",
          "tm1"
        )

        const cursor = yield* triggers.triggerCursor()
        yield* triggers.applyTriggerFeedRecord({
          sequence: cursor.head + 1,
          atMs: t0,
          kind: TRIGGER_FEED_KIND.inputCommitted,
          sessionId: travelChat.sessionId,
          journal: undefined
        })

        const queuedTravel = yield* sql<{ readonly run_only_if: string | null }>`
          SELECT json_extract(context, '$.run_only_if') AS run_only_if
          FROM automation_event_queue
          WHERE task_id = ${auto.task_id} AND source = 'event'`
        expect(queuedTravel).toEqual([
          { run_only_if: JSON.stringify(["Mentions flight changes."]) }
        ])

        const queuedCombined = yield* sql<{ readonly run_only_if: string | null }>`
          SELECT json_extract(context, '$.run_only_if') AS run_only_if
          FROM automation_event_queue
          WHERE task_id = ${combinedAuto.task_id} AND source = 'event'`
        expect(queuedCombined).toEqual([
          { run_only_if: JSON.stringify(["Action item mentioned.", "Deadline mentioned."]) }
        ])
      })
    )
  })

  it("marking a chat read leaves chat.quiet dueAt unchanged while real run activity extends it", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const sessions = yield* SessionStore
        const readState = yield* SessionReadState
        const sessionEvents = yield* SessionLifecycleEvents

        const auto = yield* catalog.create(
          newAutomation({
            name: "Quiet isolation watcher",
            prompt: "Reflect on the quiet chat",
            history: "fresh",
            triggers: [eventTrigger("chat.quiet")],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const chat = yield* sessions.create({ name: "Read isolation chat" })
        const t0 = Date.parse("2026-11-20T12:00:00.000Z")
        const t6 = t0 + 6 * 60_000
        yield* appendMessagesInTransaction(
          sql,
          chat.sessionId,
          [
            {
              message_id: "rm1",
              client_id: "rc1",
              role: ROLE.user,
              content: "Checking read isolation.",
              created_at: iso(t0)
            }
          ],
          iso(t0),
          "start",
          "rm1"
        )
        yield* sql`UPDATE sessions SET last_activity = ${iso(t0)}, has_unread = 1
          WHERE session_id = ${chat.sessionId}`

        const cursor = yield* triggers.triggerCursor()
        let lastApplied = cursor.head

        const appendSessionActivity = Effect.gen(function* () {
          const notifications: Array<Effect.Effect<void>> = []
          const unit = makeUnitOfWork((notify) =>
            Effect.sync(() => {
              notifications.push(notify)
            })
          )
          yield* sessionEvents
            .appendInTransaction("session_activity", chat.sessionId)
            .pipe(Effect.provideService(UnitOfWork, unit))
          yield* Effect.forEach(notifications, (notify) => notify, { discard: true })
        })

        const drainFeed = Effect.gen(function* () {
          let sessionActivities = 0
          while (true) {
            const { head } = yield* triggers.triggerCursor()
            const count = head - lastApplied
            if (count <= 0) return sessionActivities
            const entries = yield* Effect.scoped(
              Effect.gen(function* () {
                const opened = yield* sessionEvents.open(lastApplied)
                return yield* opened.stream.pipe(Stream.take(count), Stream.runCollect)
              })
            )
            for (const delivery of entries) {
              if (delivery.kind !== LIFECYCLE_DELIVERY.record) continue
              if (delivery.event.type === SERVER_EVENT_TYPE.sessionActivity) sessionActivities += 1
              yield* triggers.applyTriggerFeedRecord(triggerFeedRecord(delivery))
              lastApplied = Math.max(lastApplied, delivery.sequence)
            }
          }
        })

        yield* appendSessionActivity
        expect(yield* drainFeed).toBe(1)

        const dueRow = () =>
          sql<{ readonly next_attempt_at: string | null }>`
            SELECT next_attempt_at FROM automation_event_queue
            WHERE task_id = ${auto.task_id} AND source = 'event'`
        expect(yield* dueRow()).toEqual([{ next_attempt_at: iso(t0 + TEN_MINUTES_MS) }])

        yield* readState.mark(chat.sessionId)
        expect(yield* drainFeed).toBe(1)
        expect(yield* dueRow()).toEqual([{ next_attempt_at: iso(t0 + TEN_MINUTES_MS) }])

        yield* readState.mark(chat.sessionId)
        expect(yield* drainFeed).toBe(0)
        expect(yield* dueRow()).toEqual([{ next_attempt_at: iso(t0 + TEN_MINUTES_MS) }])

        yield* sql`UPDATE sessions SET last_activity = ${iso(t6)} WHERE session_id = ${chat.sessionId}`
        yield* appendSessionActivity
        expect(yield* drainFeed).toBe(1)
        expect(yield* dueRow()).toEqual([{ next_attempt_at: iso(t6 + TEN_MINUTES_MS) }])
      }).pipe(Effect.provide(PersistenceWriteQueue.layer))
    )
  })
})
