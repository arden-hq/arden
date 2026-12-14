import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect, Exit, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import {
  KEEP_GOING,
  LIMIT_SETTINGS_CHANGE,
  PLAN_STOP,
  type PlanStop
} from "@arden-hq/protocol/settings"
import { makeLimitSettingsStore } from "../src/persistence/sqlite/settings-document.js"
import { makeWriter } from "../src/persistence/sqlite/deps.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"

const backgroundStop = (percent: number): PlanStop => ({ kind: PLAN_STOP.at, percent })
const change = (value: PlanStop) =>
  [{ kind: LIMIT_SETTINGS_CHANGE.backgroundLimit, value }] as const

it.each<PlanStop>([backgroundStop(100), { kind: PLAN_STOP.unlimited }])(
  "persists a background stop of %j and rolls back a failed change",
  async (backgroundLimit) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const queue = yield* PersistenceWriteQueue
          yield* sql`CREATE TABLE monitor_state (namespace TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at TEXT NOT NULL)`
          yield* sql`CREATE TABLE chat_runs (status TEXT NOT NULL, metadata_json TEXT NOT NULL)`
          const paused = JSON.stringify({
            quota_pause: { reason: "plan_used_up", until: "2099-01-01T00:00:00Z" }
          })
          yield* sql`INSERT INTO chat_runs VALUES ('pending', ${paused})`
          const store = yield* makeLimitSettingsStore({
            writer: makeWriter({ sql, reader: sql, queue }),
            sessionEvents: { appendEventInTransaction: () => Effect.die("no notice is recorded") }
          })
          const before = yield* store.updateSettings(change(backgroundLimit))
          expect(yield* store.settings()).toEqual({
            ardenLimit: { kind: PLAN_STOP.at, percent: 90 },
            backgroundLimit,
            keepGoing: { kind: KEEP_GOING.off },
            automationLimits: {}
          })
          yield* sql`UPDATE chat_runs SET metadata_json = ${paused}`
          yield* sql`CREATE TRIGGER refuse_resume BEFORE UPDATE ON chat_runs BEGIN SELECT RAISE(ABORT, 'resume failed'); END`
          const failed = yield* Effect.exit(store.updateSettings(change(backgroundStop(75))))
          expect(Exit.isFailure(failed)).toBe(true)
          expect(yield* store.settings()).toEqual(before)
          expect(yield* sql`SELECT metadata_json FROM chat_runs`).toEqual([
            { metadata_json: paused }
          ])
          yield* sql`DROP TRIGGER refuse_resume`
          const updated = yield* store.updateSettings(change(backgroundStop(75)))
          expect(updated.backgroundLimit).toEqual(backgroundStop(75))
          expect(yield* sql`SELECT metadata_json FROM chat_runs`).toEqual([{ metadata_json: "{}" }])
          yield* sql`UPDATE chat_runs SET metadata_json = ${paused}`
          yield* sql`INSERT INTO chat_runs VALUES ('completed', ${paused})`
          const backgroundPause = JSON.stringify({
            quota_pause: { reason: "background_limit", until: "2099-01-01T00:00:00Z" }
          })
          yield* sql`INSERT INTO chat_runs VALUES ('pending', ${backgroundPause})`
          yield* store.recheckPausedRuns()
          yield* store.recheckPausedRuns()
          expect(yield* store.settings()).toEqual(updated)
          expect(
            yield* sql`SELECT status, metadata_json FROM chat_runs ORDER BY status, metadata_json`
          ).toEqual([
            { status: "completed", metadata_json: paused },
            { status: "pending", metadata_json: backgroundPause },
            { status: "pending", metadata_json: "{}" }
          ])
        })
      ).pipe(
        Effect.provide(
          Layer.merge(SqliteClient.layer({ filename: ":memory:" }), PersistenceWriteQueue.layer)
        )
      )
    )
  }
)

it("deduplicates limit_crossed notices and keeps resetsAt stable while a window is open", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const queue = yield* PersistenceWriteQueue
        yield* sql`CREATE TABLE monitor_state (namespace TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at TEXT NOT NULL)`
        yield* sql`CREATE TABLE chat_runs (status TEXT NOT NULL, metadata_json TEXT NOT NULL)`
        const events: Array<unknown> = []
        const store = yield* makeLimitSettingsStore({
          writer: makeWriter({ sql, reader: sql, queue }),
          sessionEvents: {
            appendEventInTransaction: (event) =>
              Effect.sync(() => {
                events.push(event)
                return { records: [], headSequence: events.length }
              })
          }
        })
        const base = {
          level: "background" as const,
          usedPercent: 81,
          limitPercent: 80,
          windowSeconds: 604_800
        }
        yield* store.recordNotice({ ...base, resetsAt: "2099-12-19T05:00:00.000Z" })
        yield* store.recordNotice({
          ...base,
          usedPercent: 82,
          resetsAt: "2099-12-19T05:00:01.412Z"
        })
        const midRows = yield* sql<{
          readonly resets_at: string
          readonly used_percent: number
        }>`SELECT json_extract(state, '$.resetsAt') AS resets_at,
             json_extract(state, '$.usedPercent') AS used_percent
           FROM monitor_state WHERE namespace = 'plan_limit_notice'`
        expect(midRows).toEqual([{ resets_at: "2099-12-19T05:00:00.000Z", used_percent: 82 }])

        yield* sql`UPDATE monitor_state
           SET state = json_set(state, '$.resetsAt', '2000-01-01T00:00:00.000Z')
           WHERE namespace = 'plan_limit_notice'`
        yield* store.recordNotice({ ...base, resetsAt: "2099-12-26T05:00:00.000Z" })
        const nextRows = yield* sql<{
          readonly resets_at: string
        }>`SELECT json_extract(state, '$.resetsAt') AS resets_at
           FROM monitor_state WHERE namespace = 'plan_limit_notice'`
        expect(nextRows).toEqual([{ resets_at: "2099-12-26T05:00:00.000Z" }])
        expect(events).toEqual([
          {
            type: "limit_crossed",
            level: "background",
            used_percent: 81,
            limit_percent: 80,
            window_seconds: 604_800,
            resets_at: "2099-12-19T05:00:00.000Z",
            produced_by: null,
            chain_depth: 0
          },
          {
            type: "limit_crossed",
            level: "background",
            used_percent: 81,
            limit_percent: 80,
            window_seconds: 604_800,
            resets_at: "2099-12-26T05:00:00.000Z",
            produced_by: null,
            chain_depth: 0
          }
        ])
      })
    ).pipe(
      Effect.provide(
        Layer.merge(SqliteClient.layer({ filename: ":memory:" }), PersistenceWriteQueue.layer)
      )
    )
  )
})
