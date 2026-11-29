import { Cause, Effect, Exit } from "effect"
import { describe, expect, it } from "vitest"

import {
  drainOutbox,
  drainOutboxToIdle,
  nextOutboxAttemptAt,
  nextOutboxRetry,
  OUTBOX_FAILURE,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RETRY_DECISION,
  type Outbox
} from "../src/runtime/outbox.js"

const outbox = (
  rows: ReadonlyArray<string>,
  delivered: string[],
  deferred: string[]
): Outbox<string, never, never> => ({
  name: "test",
  pending: Effect.succeed(rows),
  deliver: (row) => {
    if (row === "fails") return Effect.fail(new Error("busy"))
    if (row === "dies") return Effect.die(new Error("defect"))
    delivered.push(row)
    return Effect.succeed(row !== "settled")
  },
  defer: (row, cause) =>
    Effect.sync(() => {
      deferred.push(`${row}:${Cause.hasDies(cause) ? "defect" : "failure"}`)
    }),
  nextAttemptAt: () => Effect.succeed(undefined)
})

describe("outbox drainer", () => {
  it("delivers oldest first, defers failures and defects, and counts only deliveries", async () => {
    const delivered: string[] = []
    const deferred: string[] = []
    const count = await Effect.runPromise(
      drainOutbox(outbox(["first", "fails", "settled", "dies", "last"], delivered, deferred))
    )
    expect(delivered).toEqual(["first", "settled", "last"])
    expect(deferred).toEqual(["fails:failure", "dies:defect"])
    expect(count).toBe(2)
  })

  it("fails the batch when the due rows cannot be read", async () => {
    const failing: Outbox<string, string, never> = {
      name: "test",
      pending: Effect.fail("unreadable"),
      deliver: () => Effect.succeed(true),
      defer: () => Effect.void,
      nextAttemptAt: () => Effect.succeed(undefined)
    }
    const exit = await Effect.runPromiseExit(drainOutbox(failing))
    expect(Exit.isFailure(exit)).toBe(true)
  })

  it("backs off per failed attempt, capped at 30 seconds", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z")
    expect(
      [1, 2, 3, 4, 5, 6, 9].map(
        (attempt) => (Date.parse(nextOutboxAttemptAt(now, attempt)) - now) / 1_000
      )
    ).toEqual([1, 2, 4, 8, 16, 30, 30])
  })

  it("transitions to dead_letter once attempt reaches maxAttempts", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z")
    expect(nextOutboxRetry(now, OUTBOX_MAX_ATTEMPTS - 1)).toEqual({
      kind: OUTBOX_RETRY_DECISION.retry,
      attempt: OUTBOX_MAX_ATTEMPTS - 1,
      nextAttemptAt: "2026-01-01T00:00:30.000Z"
    })
    expect(nextOutboxRetry(now, OUTBOX_MAX_ATTEMPTS)).toEqual({
      kind: OUTBOX_RETRY_DECISION.deadLetter,
      attempt: OUTBOX_MAX_ATTEMPTS
    })
  })

  it("dead-letters permanent failures immediately and transient failures once retries reach the cap", async () => {
    interface Row {
      readonly id: string
      readonly attempt: number
      readonly failure: "permanent" | "transient"
    }
    const deferred: string[] = []
    const deadLettered: string[] = []
    const rows: ReadonlyArray<Row> = [
      { id: "permanent-first-try", attempt: 0, failure: "permanent" },
      { id: "transient-below-cap", attempt: 1, failure: "transient" },
      { id: "transient-at-cap", attempt: 2, failure: "transient" }
    ]
    const bounded: Outbox<Row, never, never> = {
      name: "bounded-test",
      pending: Effect.succeed(rows),
      deliver: (row) => Effect.fail(row.failure),
      attemptOf: (row) => row.attempt,
      maxAttempts: 3,
      classifyFailure: (cause) =>
        Cause.squash(cause) === "permanent" ? OUTBOX_FAILURE.permanent : OUTBOX_FAILURE.transient,
      defer: (row) =>
        Effect.sync(() => {
          deferred.push(row.id)
        }),
      deadLetter: (row) =>
        Effect.sync(() => {
          deadLettered.push(row.id)
        }),
      nextAttemptAt: () => Effect.succeed(undefined)
    }

    expect(await Effect.runPromise(drainOutbox(bounded))).toBe(0)
    expect(deferred).toEqual(["transient-below-cap"])
    expect(deadLettered).toEqual(["permanent-first-try", "transient-at-cap"])
  })
})

describe("drainOutboxToIdle", () => {
  it("asks for the next deadline as of the start of the last drain, so no retry falls between", async () => {
    const queue = ["a", "b"]
    const seen: Array<{ readonly asOf: number; readonly lastPendingAt: number }> = []
    let lastPendingAt = 0
    const result = await Effect.runPromise(
      drainOutboxToIdle<string, never, never>({
        name: "test",
        pending: Effect.sync(() => {
          lastPendingAt = Date.now()
          return queue.slice(0, 1)
        }),
        deliver: () =>
          Effect.sync(() => {
            queue.shift()
            return true
          }),
        defer: () => Effect.void,
        nextAttemptAt: (asOf) =>
          Effect.sync(() => {
            seen.push({ asOf, lastPendingAt })
            return 42
          })
      })
    )
    expect(queue).toEqual([])
    expect(result).toBe(42)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.asOf).toBeLessThanOrEqual(seen[0]?.lastPendingAt ?? 0)
  })
})
