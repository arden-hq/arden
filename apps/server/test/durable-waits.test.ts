import { Effect, Exit } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import {
  SCRIPT_PARKING,
  ScriptDurability,
  ScriptSessionKv
} from "../src/persistence/scripts/durable.js"
import { SavedScriptStore } from "../src/persistence/scripts/saved-store.js"

import { SessionStore } from "../src/persistence/sessions/store.js"
import type { WallClock } from "../src/runtime/clock.js"
import { makeDurableHost } from "../src/workflows/durable-host.js"
import { ScriptSuspended } from "../src/workflows/runtime/script-durable.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { createSessionScratchStore } from "../src/workflows/runtime/session-scratch.js"
import { runTestDatabase, withTempDatabaseFile } from "./fixtures/temp-database.js"

const origin = { originRunId: "run-wait", originToolCallId: "call-wait" }
const ref = "wf-wait"

const manualClock = (start: number): { readonly clock: WallClock; set: (at: number) => void } => {
  let at = start
  return {
    clock: { now: () => at },
    set: (next) => {
      at = next
    }
  }
}

const createSession = (filename: string) =>
  runTestDatabase(
    filename,
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const session = yield* sessions.create({ name: "Waits" })
      return session.sessionId
    })
  )

const attempt = (input: {
  readonly code: string
  readonly durability: ScriptDurability["Service"]
  readonly kv?: ScriptSessionKv["Service"]
  readonly sessionId: string
  readonly clock: WallClock
}) =>
  Effect.gen(function* () {
    const record = { ref, sessionId: input.sessionId }
    const segment = yield* input.durability.segment(record)
    const signal = new AbortController().signal
    const kv = input.kv
    const scratch =
      kv === undefined
        ? undefined
        : createSessionScratchStore({
            persistence: {
              load: (sessionId) => Effect.runPromise(kv.load(sessionId)),
              commit: (sessionId, ops) =>
                Effect.runPromise(kv.commit({ sessionId, ops, now: input.clock.now() }))
            }
          }).forSession(input.sessionId)
    return yield* Effect.promise(() =>
      executeScript({
        code: input.code,
        args: segment.input ?? {},
        parentToolCallId: origin.originToolCallId,
        signal,
        executionProfileHash: "profile",
        agent: async () => null,
        tool: async () => null,
        scratch,
        durable: makeDurableHost({
          durability: input.durability,
          journal: undefined,
          origin,
          record,
          segment: segment.segment,
          clock: input.clock,
          signal,
          beforeSuspend: async () => undefined
        })
      }).then(
        (outcome) => ({ kind: "outcome", outcome }) as const,
        (cause: unknown) => {
          if (cause instanceof ScriptSuspended)
            return { kind: "suspended", suspension: cause.suspension } as const
          throw cause
        }
      )
    )
  })

describe("durable script waits", () => {
  it("journals now(), parks on sleepUntil, wakes on the injected clock and replays the same values after a restart", async () => {
    await withTempDatabaseFile(async (filename) => {
      const sessionId = await createSession(filename)
      const time = manualClock(1_000)
      const code = [
        "const a = await now();",
        "const slept = await sleepUntil(a + 1000);",
        "const b = await now();",
        "return { a, slept, b };"
      ].join("\n")
      const firstRun = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const durability = yield* ScriptDurability
          const first = yield* attempt({ code, durability, sessionId, clock: time.clock })
          const early = yield* durability.sweep(1_500)
          const parkedEarly = yield* durability.parking(ref)
          time.set(2_500)
          const due = yield* durability.sweep(2_500)
          const parkedDue = yield* durability.parking(ref)
          const second = yield* attempt({ code, durability, sessionId, clock: time.clock })
          return { first, early, parkedEarly, due, parkedDue, second }
        })
      )
      expect(firstRun).toEqual({
        first: {
          kind: "suspended",
          suspension: { kind: "wait", wait: { kind: "sleep", wakeAtMs: 2_000 } }
        },
        early: { woken: [], nextWakeAt: 2_000 },
        parkedEarly: SCRIPT_PARKING.waiting,
        due: { woken: [ref], nextWakeAt: undefined },
        parkedDue: SCRIPT_PARKING.woken,
        second: {
          kind: "outcome",
          outcome: expect.objectContaining({
            status: "completed",
            value: { a: 1_000, slept: { kind: "woke", at: 2_000 }, b: 2_500 }
          })
        }
      })

      time.set(9_000)
      const afterRestart = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const durability = yield* ScriptDurability
          return yield* attempt({ code, durability, sessionId, clock: time.clock })
        })
      )
      expect(afterRestart).toEqual({
        kind: "outcome",
        outcome: expect.objectContaining({
          status: "completed",
          value: { a: 1_000, slept: { kind: "woke", at: 2_000 }, b: 2_500 }
        })
      })
    })
  })

  it("settles waitForEvent with an event that arrived before the wait, skipping events that do not match", async () => {
    await withTempDatabaseFile(async (filename) => {
      const sessionId = await createSession(filename)
      const time = manualClock(1_000)
      const code = [
        "await now();",
        "await sleepUntil(2000);",
        'return await waitForEvent({ topic: "email.received", match: { from: "ana@example.com" } });'
      ].join("\n")
      const result = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const durability = yield* ScriptDurability
          const parked = yield* attempt({ code, durability, sessionId, clock: time.clock })
          const before = yield* durability.publish({
            topic: "email.received",
            payload: { event_key: "m-0", from: "bob@example.com" },
            now: 1_400
          })
          const matching = yield* durability.publish({
            topic: "email.received",
            payload: { event_key: "m-1", from: "ana@example.com" },
            now: 1_500
          })
          time.set(2_500)
          yield* durability.sweep(2_500)
          const resumed = yield* attempt({ code, durability, sessionId, clock: time.clock })
          return { parked: parked.kind, before, matching, resumed }
        })
      )
      expect(result).toEqual({
        parked: "suspended",
        before: 1,
        matching: 2,
        resumed: {
          kind: "outcome",
          outcome: expect.objectContaining({
            status: "completed",
            value: {
              kind: "event",
              event: {
                seq: 2,
                topic: "email.received",
                at: "1970-01-01T00:00:01.500Z",
                payload: { event_key: "m-1", from: "ana@example.com" }
              }
            }
          })
        }
      })
    })
  })

  it("settles an event wait exactly once when its timeout and a late event race", async () => {
    await withTempDatabaseFile(async (filename) => {
      const sessionId = await createSession(filename)
      const time = manualClock(1_000)
      const code = [
        "await now();",
        'return await waitForEvent({ topic: "calendar.event_updated" }, { until: 5000 });'
      ].join("\n")
      const result = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const durability = yield* ScriptDurability
          const sql = yield* SqlClient.SqlClient
          const parked = yield* attempt({ code, durability, sessionId, clock: time.clock })
          const timedOut = yield* durability.sweep(6_000)
          const late = yield* durability.publish({
            topic: "calendar.event_updated",
            payload: { event_key: "e-1" },
            now: 6_100
          })
          const again = yield* durability.sweep(6_200)
          time.set(6_300)
          const resumed = yield* attempt({ code, durability, sessionId, clock: time.clock })
          const rows = yield* sql<{ readonly status: string; readonly result_json: string }>`
            SELECT status, result_json FROM script_waits WHERE script_ref = ${ref}`
          return { parked: parked.kind, timedOut, late, again, resumed, rows }
        })
      )
      expect(result).toEqual({
        parked: "suspended",
        timedOut: { woken: [ref], nextWakeAt: undefined },
        late: 1,
        again: { woken: [], nextWakeAt: undefined },
        resumed: {
          kind: "outcome",
          outcome: expect.objectContaining({
            status: "completed",
            value: { kind: "timeout", at: 5_000 }
          })
        },
        rows: [{ status: "settled", result_json: JSON.stringify({ kind: "timeout", at: 5_000 }) }]
      })
    })
  })

  it("forgets a cancelled script's waits so no sweep wakes it and drops events no segment can read", async () => {
    await withTempDatabaseFile(async (filename) => {
      const sessionId = await createSession(filename)
      const time = manualClock(1_000)
      const result = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const durability = yield* ScriptDurability
          const sql = yield* SqlClient.SqlClient
          yield* attempt({
            code: 'return await waitForEvent({ topic: "email.received" });',
            durability,
            sessionId,
            clock: time.clock
          })
          const parked = yield* durability.parking(ref)
          yield* durability.release(ref)
          const ignored = yield* durability.publish({
            topic: "email.received",
            payload: { event_key: "m-1" },
            now: 2_000
          })
          const sweep = yield* durability.sweep(99_000)
          const rows = yield* sql<{ readonly n: number }>`
            SELECT (SELECT COUNT(*) FROM script_waits) + (SELECT COUNT(*) FROM script_segments)
              + (SELECT COUNT(*) FROM script_events) AS n`
          return { parked, after: yield* durability.parking(ref), ignored, sweep, rows }
        })
      )
      expect(result).toEqual({
        parked: SCRIPT_PARKING.waiting,
        after: SCRIPT_PARKING.none,
        ignored: undefined,
        sweep: { woken: [], nextWakeAt: undefined },
        rows: [{ n: 0 }]
      })
    })
  })

  it("continueAsNew fences each segment, starts the next with fresh records and keeps scratch across a restart", async () => {
    await withTempDatabaseFile(async (filename) => {
      const sessionId = await createSession(filename)
      const time = manualClock(1_000)
      const code = [
        "const n = args.n ?? 0;",
        "await now();",
        'await scratch.put("count", n);',
        "if (n < 2) await continueAsNew({ n: n + 1 });",
        'return { n, count: await scratch.get("count") };'
      ].join("\n")
      const result = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const durability = yield* ScriptDurability
          const kv = yield* ScriptSessionKv
          const sql = yield* SqlClient.SqlClient
          const steps: Array<unknown> = []
          for (let step = 0; step < 3; step += 1) {
            steps.push(yield* attempt({ code, durability, kv, sessionId, clock: time.clock }))
          }
          const segments = yield* sql<{ readonly segment: number; readonly status: string }>`
            SELECT segment, status FROM script_segments WHERE script_ref = ${ref} ORDER BY segment`
          const reads = yield* sql<{ readonly segment: number }>`
            SELECT segment FROM script_clock_reads WHERE script_ref = ${ref}`
          const record = { ref, sessionId }
          const again = yield* Effect.exit(
            durability.rollOver({ ...record, segment: 1, nextInput: {}, now: 3_000 })
          )
          const stale = yield* Effect.exit(
            durability.readClock({ ...record, segment: 0, seq: 0, now: 3_000 })
          )
          return {
            steps,
            segments,
            reads,
            againFenced: Exit.isFailure(again),
            staleFenced: Exit.isFailure(stale)
          }
        })
      )
      expect(result).toEqual({
        steps: [
          { kind: "suspended", suspension: { kind: "continued", segment: 1 } },
          { kind: "suspended", suspension: { kind: "continued", segment: 2 } },
          {
            kind: "outcome",
            outcome: expect.objectContaining({ status: "completed", value: { n: 2, count: 2 } })
          }
        ],
        segments: [
          { segment: 1, status: "rolled_over" },
          { segment: 2, status: "active" }
        ],
        reads: [{ segment: 2 }],
        againFenced: true,
        staleFenced: true
      })

      const restarted = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const kv = yield* ScriptSessionKv
          const scratch = createSessionScratchStore({
            persistence: {
              load: (id) => Effect.runPromise(kv.load(id)),
              commit: (id, ops) => Effect.runPromise(kv.commit({ sessionId: id, ops, now: 9_000 }))
            }
          }).forSession(sessionId)
          return yield* Effect.promise(async () => (await scratch.beginRun()).get("count"))
        })
      )
      expect(restarted).toBe(2)
    })
  })

  it("migration 0244 rejects a settled wait without its result", async () => {
    await withTempDatabaseFile(async (filename) => {
      const sessionId = await createSession(filename)
      const outcome = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`INSERT INTO script_segments (script_ref, segment, session_id, status, event_cursor, created_at)
            VALUES (${ref}, 0, ${sessionId}, 'active', 0, '2026-12-18T00:00:00.000Z')`
          return yield* Effect.exit(sql`INSERT INTO script_waits (wait_id, script_ref, segment,
              wait_seq, kind, wake_at_ms, status, created_at, settled_at)
            VALUES ('w', ${ref}, 0, 0, 'sleep', 1, 'settled', '2026-12-18T00:00:00.000Z',
              '2026-12-18T00:00:00.000Z')`)
        })
      )
      expect(Exit.isFailure(outcome)).toBe(true)
    })
  })
})

it("checks the whole replayed filter and times out even if a late match arrives before the sweep", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const result = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const at = { ref, sessionId, segment: 0, seq: 0 }
        const spec = {
          kind: "event",
          filter: { topic: "email.received", match: { owner: "A", account: "B" } },
          timeoutAtMs: 2_000
        } as const
        const waiting = yield* durability.wait({ ...at, spec, now: 1_000 })
        const equivalent = yield* durability.wait({
          ...at,
          spec: { ...spec, filter: { ...spec.filter, match: { account: "B", owner: "A" } } },
          now: 1_100
        })
        const changed = yield* Effect.exit(
          durability.wait({
            ...at,
            spec: { ...spec, filter: { ...spec.filter, match: { owner: "C", account: "B" } } },
            now: 1_200
          })
        )
        yield* durability.publish({
          topic: "email.received",
          payload: spec.filter.match,
          now: 2_001
        })
        yield* durability.sweep(2_002)
        const timed = yield* durability.wait({ ...at, spec, now: 2_003 })
        return { waiting, equivalent, changed: Exit.isFailure(changed), timed }
      })
    )
    expect(result).toEqual({
      waiting: { kind: "waiting" },
      equivalent: { kind: "waiting" },
      changed: true,
      timed: { kind: "settled", result: { kind: "timeout", at: 2_000 } }
    })
  })
})

it("rolls back scratch when the saved-state version precondition aborts a rollover", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const result = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const kv = yield* ScriptSessionKv
        const record = { ref, sessionId }
        yield* durability.readClock({ ...record, segment: 0, seq: 0, now: 1_000 })
        const rolled = yield* Effect.exit(
          durability.rollOver({
            ...record,
            segment: 0,
            nextInput: {},
            now: 2_000,
            writes: {
              scratch: [{ kind: "put", key: "uncommitted", json: "true" }],
              saved: [
                { slug: "missing", expectedVersion: 7, ops: [{ kind: "put", key: "x", value: 1 }] }
              ]
            }
          })
        )
        return {
          failed: Exit.isFailure(rolled),
          segment: yield* durability.segment(record),
          kv: yield* kv.load(sessionId)
        }
      })
    )
    expect(result).toEqual({ failed: true, segment: { segment: 0, input: undefined }, kv: [] })
  })
})

it("enforces the scratch quota across competing commits and cascades durable records on session deletion", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const result = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const kv = yield* ScriptSessionKv
        const sql = yield* SqlClient.SqlClient
        yield* durability.readClock({ ref, sessionId, segment: 0, seq: 0, now: 1_000 })
        yield* durability.wait({
          ref,
          sessionId,
          segment: 0,
          seq: 0,
          spec: { kind: "sleep", wakeAtMs: 3_000 },
          now: 1_000
        })
        yield* durability.publish({ topic: "email.received", payload: {}, now: 1_001 })
        yield* kv.commit({
          sessionId,
          ops: Array.from({ length: 63 }, (_, n) => ({
            kind: "put" as const,
            key: `k${n}`,
            json: "0"
          })),
          now: 1_100
        })
        const writes = yield* Effect.forEach(
          ["a", "b"],
          (key) =>
            Effect.exit(
              kv.commit({ sessionId, ops: [{ kind: "put", key, json: "0" }], now: 1_200 })
            ),
          { concurrency: 2 }
        )
        const keys = (yield* kv.load(sessionId)).length
        yield* sql`DELETE FROM sessions WHERE session_id = ${sessionId}`
        yield* durability.sweep(4_000)
        const rows = yield* sql<{ readonly n: number }>`
          SELECT (SELECT COUNT(*) FROM script_clock_reads) + (SELECT COUNT(*) FROM script_waits)
            + (SELECT COUNT(*) FROM script_segments) + (SELECT COUNT(*) FROM script_events)
            + (SELECT COUNT(*) FROM script_session_kv) AS n`
        return { rejected: writes.filter(Exit.isFailure).length, keys, rows }
      })
    )
    expect(result).toEqual({ rejected: 1, keys: 64, rows: [{ n: 0 }] })
  })
})

it("reaps abandoned inline segments while leaving tracked waits eligible", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const outcome = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const spec = { kind: "sleep", wakeAtMs: 2_000 } as const
        yield* durability.wait({ ref, sessionId, origin, segment: 0, seq: 0, spec, now: 1_000 })
        yield* durability.wait({ ref: "owned", sessionId, segment: 0, seq: 0, spec, now: 1_000 })
        const sweep = yield* durability.sweep(2_000)
        return {
          sweep,
          orphan: yield* durability.parking(ref),
          survivor: yield* durability.parking("owned")
        }
      })
    )
    expect(outcome).toEqual({
      sweep: { woken: ["owned"], nextWakeAt: undefined },
      orphan: SCRIPT_PARKING.none,
      survivor: SCRIPT_PARKING.woken
    })
  })
})

it("replays its original scratch snapshot after another run writes to the chat", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const time = manualClock(1_000)
    const code = 'const first = await scratch.get("value"); await sleepUntil(2000); return first;'
    const parked = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const kv = yield* ScriptSessionKv
        yield* kv.commit({ sessionId, ops: [{ kind: "put", key: "value", json: "1" }], now: 1_000 })
        const result = yield* attempt({ code, durability, kv, sessionId, clock: time.clock })
        yield* kv.commit({ sessionId, ops: [{ kind: "put", key: "value", json: "2" }], now: 1_500 })
        return result
      })
    )
    expect(parked.kind).toBe("suspended")
    time.set(2_000)
    const replay = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const kv = yield* ScriptSessionKv
        yield* durability.sweep(2_000)
        return yield* attempt({ code, durability, kv, sessionId, clock: time.clock })
      })
    )
    expect(replay).toMatchObject({ kind: "outcome", outcome: { status: "completed", value: 1 } })
  })
})

it("pins saved-state reads across replay and refuses to replace a newer version", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const slug = "replay-state"
    const record = { ref, sessionId, segment: 0, slug, now: 1_000 }
    const initial = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const saved = yield* SavedScriptStore
        yield* saved.save({ slug, description: "State fixture", code: "return null" })
        yield* saved.commitStateBatch([
          { slug, expectedVersion: 0, ops: [{ kind: "put", key: "n", value: 1 }] }
        ])
        const snapshot = yield* durability.savedStateSnapshot(record)
        yield* saved.commitStateBatch([
          { slug, expectedVersion: 1, ops: [{ kind: "put", key: "n", value: 2 }] }
        ])
        return snapshot
      })
    )
    const replay = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const saved = yield* SavedScriptStore
        const snapshot = yield* durability.savedStateSnapshot({ ...record, now: 2_000 })
        const rollover = yield* Effect.exit(
          durability.rollOver({
            ...record,
            nextInput: {},
            writes: {
              scratch: [],
              saved: [
                {
                  slug,
                  expectedVersion: snapshot.version,
                  ops: [{ kind: "put", key: "n", value: 3 }]
                }
              ]
            }
          })
        )
        return {
          snapshot,
          rejected: Exit.isFailure(rollover),
          current: yield* saved.loadState(slug)
        }
      })
    )
    expect(initial).toEqual({ version: 1, values: { n: 1 } })
    expect(replay).toEqual({
      snapshot: initial,
      rejected: true,
      current: { version: 2, values: { n: 2 } }
    })
  })
})

it("rejects overlapping durable waits before recording a second wake", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const time = manualClock(1_000)
    const code = `
      const timer = sleepUntil(2000);
      const rejected = waitForEvent({ topic: "email.received" }).catch((error) => error.message);
      await timer;
      return await rejected;
    `
    const result = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const parked = yield* attempt({ code, durability, sessionId, clock: time.clock })
        const listening = yield* durability.waitingOn("email.received")
        time.set(2_000)
        yield* durability.sweep(2_000)
        const replay = yield* attempt({ code, durability, sessionId, clock: time.clock })
        return { parked, listening, replay }
      })
    )
    expect(result).toMatchObject({
      parked: { kind: "suspended" },
      listening: false,
      replay: {
        kind: "outcome",
        outcome: { status: "completed", value: "Await the current wait before starting another" }
      }
    })
  })
})
