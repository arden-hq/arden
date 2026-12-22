import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { Cause, Effect, Queue, Stream } from "effect"
import { timerSleep } from "../../lib/timer-sleep.js"
import {
  LIFECYCLE_DELIVERY,
  type SessionLifecycleDelivery,
  type SessionLifecycleEvents
} from "./events.js"
import { INTERNAL_LIFECYCLE_EVENT } from "./internal-events.js"

const DEFAULT_RUN_WAIT_SAFETY_TIMEOUT_MS = 30_000

export const AWAIT_RUN_DECISION = {
  wait: "wait",
  done: "done"
} as const

export type AwaitRunDecision<Result> =
  | { readonly kind: typeof AWAIT_RUN_DECISION.wait }
  | { readonly kind: typeof AWAIT_RUN_DECISION.done; readonly value: Result }

const matchesRunWake = (
  delivery: SessionLifecycleDelivery,
  runId?: string,
  sessionId?: string
): boolean => {
  if (delivery.kind === LIFECYCLE_DELIVERY.reset) return true
  const { event } = delivery
  if (event.type === INTERNAL_LIFECYCLE_EVENT.limitCrossed) return true
  if (event.type === SERVER_EVENT_TYPE.sessionBlockingWork) return event.session_id === sessionId
  if (
    event.type === INTERNAL_LIFECYCLE_EVENT.runSettled ||
    event.type === INTERNAL_LIFECYCLE_EVENT.runFenced
  ) {
    return sessionId === undefined
      ? runId === undefined || event.run_id === runId
      : event.session_id === sessionId
  }
  return false
}

export const awaitRunState = Effect.fn("SessionLifecycleEvents.awaitRunState")(function* <
  Observed,
  Result,
  E,
  R
>(options: {
  readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "open">
  readonly observe: Effect.Effect<Observed, E, R>
  readonly decide: (observed: Observed) => AwaitRunDecision<Result>
  readonly runId?: string
  readonly sessionId?: string
  readonly safetyTimeoutMs?: number
}): Effect.fn.Return<Result, E, R> {
  const safetyTimeoutMs = options.safetyTimeoutMs ?? DEFAULT_RUN_WAIT_SAFETY_TIMEOUT_MS
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const wake = yield* Queue.sliding<void>(1)
      const opened = yield* options.sessionEvents.open().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not subscribe to run lifecycle events; using safety sweep", {
                cause
              }).pipe(Effect.as(undefined))
        )
      )
      if (opened !== undefined) {
        yield* opened.stream.pipe(
          Stream.filter((delivery) => matchesRunWake(delivery, options.runId, options.sessionId)),
          Stream.runForEach(() => Queue.offer(wake, undefined).pipe(Effect.asVoid)),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning(
                  "Run lifecycle subscription ended; falling back to safety sweep",
                  { cause }
                ).pipe(Effect.andThen(Queue.offer(wake, undefined)), Effect.asVoid)
          ),
          Effect.forkScoped
        )
      }
      while (true) {
        const decision = options.decide(yield* options.observe)
        if (decision.kind === AWAIT_RUN_DECISION.done) return decision.value
        yield* Effect.raceFirst(Queue.take(wake), timerSleep(safetyTimeoutMs))
      }
    })
  )
})
