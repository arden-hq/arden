import { ladderDelayMs } from "@arden-hq/std/retry"
import { type Cause, Duration, Effect, Exit } from "effect"
import { iso } from "./clock.js"

export const OUTBOX_MAX_ATTEMPTS = 20

export const OUTBOX_FAILURE = {
  transient: "transient",
  permanent: "permanent"
} as const

export type OutboxFailureKind = (typeof OUTBOX_FAILURE)[keyof typeof OUTBOX_FAILURE]

export const OUTBOX_RETRY_DECISION = {
  retry: "retry",
  deadLetter: "dead_letter"
} as const

export type OutboxRetryDecision =
  | {
      readonly kind: typeof OUTBOX_RETRY_DECISION.retry
      readonly attempt: number
      readonly nextAttemptAt: string
    }
  | {
      readonly kind: typeof OUTBOX_RETRY_DECISION.deadLetter
      readonly attempt: number
    }

export interface Outbox<Row, E, R> {
  readonly name: string
  readonly pending: Effect.Effect<ReadonlyArray<Row>, E, R>
  readonly deliver: (row: Row) => Effect.Effect<boolean, unknown, R>
  readonly defer: (row: Row, cause: Cause.Cause<unknown>) => Effect.Effect<void, never, R>
  readonly deadLetter?: (row: Row, cause: Cause.Cause<unknown>) => Effect.Effect<void, never, R>
  readonly classifyFailure?: (cause: Cause.Cause<unknown>) => OutboxFailureKind
  readonly attemptOf?: (row: Row) => number
  readonly maxAttempts?: number
}

export interface OutboxPolling {
  readonly first: Duration.Duration
  readonly last: Duration.Duration
}

export const pollEverySecond: OutboxPolling = {
  first: Duration.seconds(1),
  last: Duration.seconds(1)
}

const RETRY_LADDER_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const

export const outboxRetryDelayMs = (attempt: number): number =>
  ladderDelayMs(RETRY_LADDER_MS, attempt)

export const nextOutboxAttemptAt = (nowMillis: number, attempt: number): string =>
  iso(nowMillis + outboxRetryDelayMs(attempt))

export const nextOutboxRetry = (
  nowMillis: number,
  attempt: number,
  maxAttempts = OUTBOX_MAX_ATTEMPTS
): OutboxRetryDecision =>
  attempt >= maxAttempts
    ? { kind: OUTBOX_RETRY_DECISION.deadLetter, attempt }
    : {
        kind: OUTBOX_RETRY_DECISION.retry,
        attempt,
        nextAttemptAt: nextOutboxAttemptAt(nowMillis, attempt)
      }

const shouldDeadLetter = <Row, E, R>(
  outbox: Outbox<Row, E, R>,
  row: Row,
  cause: Cause.Cause<unknown>
): boolean => {
  if (outbox.classifyFailure?.(cause) === OUTBOX_FAILURE.permanent) return true
  if (outbox.attemptOf === undefined) return false
  return outbox.attemptOf(row) + 1 >= (outbox.maxAttempts ?? OUTBOX_MAX_ATTEMPTS)
}

export const drainOutbox = Effect.fn("Outbox.drain")(function* <Row, E, R>(
  outbox: Outbox<Row, E, R>
): Effect.fn.Return<number, E, R> {
  yield* Effect.annotateCurrentSpan("outbox", outbox.name)
  const rows = yield* outbox.pending
  let delivered = 0
  for (const row of rows) {
    const exit = yield* Effect.exit(outbox.deliver(row))
    if (Exit.isFailure(exit)) {
      if (outbox.deadLetter !== undefined && shouldDeadLetter(outbox, row, exit.cause))
        yield* outbox.deadLetter(row, exit.cause)
      else yield* outbox.defer(row, exit.cause)
    } else if (exit.value) delivered += 1
  }
  return delivered
})

export const runOutbox = Effect.fn("Outbox.run")(function* <Row, E, R>(
  outbox: Outbox<Row, E, R>,
  polling: OutboxPolling
): Effect.fn.Return<never, never, R> {
  let wait = polling.first
  while (true) {
    yield* Effect.sleep(wait)
    const delivered = yield* drainOutbox(outbox).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Outbox drain failed; rows stay pending", {
          outbox: outbox.name,
          cause
        }).pipe(Effect.as(0))
      )
    )
    wait = delivered > 0 ? polling.first : Duration.min(Duration.times(wait, 2), polling.last)
  }
})
