import { Cause, Clock, Context, Effect, Layer, Option, Queue, type Scope } from "effect"
import { timerSleep } from "../lib/timer-sleep.js"
import { UnitOfWork } from "../persistence/unit-of-work.js"
import { drainOutboxToIdle, outboxRetryDelayMs, type Outbox } from "./outbox.js"

export const DELIVERY_OUTBOX = {
  workArrivals: "work_arrivals",
  revokedRuns: "revoked_runs",
  scriptResults: "script_results",
  communication: "communication",
  posts: "posts",
  reactionWakes: "reaction_wakes",
  scriptWaits: "script_waits",
  terminalNotices: "terminal_notices"
} as const

export type OutboxKey = (typeof DELIVERY_OUTBOX)[keyof typeof DELIVERY_OUTBOX]

const DEFAULT_DELIVERY_SAFETY_INTERVAL_MS = 30_000
const MIN_RETRY_WAIT_MS = 50

interface DeliveryScheduleOptions {
  readonly safetyIntervalMs?: number
}

export interface DeliverySchedulerService {
  readonly notify: (key: OutboxKey) => Effect.Effect<void>
  readonly register: <Row, E, R>(
    key: OutboxKey,
    outbox: Outbox<Row, E, R>,
    options?: DeliveryScheduleOptions
  ) => Effect.Effect<void, never, R | Scope.Scope>
  readonly registerTask: <E, R>(
    key: OutboxKey,
    name: string,
    run: Effect.Effect<number | undefined, E, R>,
    options?: DeliveryScheduleOptions
  ) => Effect.Effect<void, never, R | Scope.Scope>
}

interface WakeChannel {
  readonly signal: Queue.Queue<void>
  runNow: boolean
}

const waitForNextPass = Effect.fn("DeliveryScheduler.waitForNextPass")(function* (
  channel: WakeChannel,
  safetyIntervalMs: number,
  dueAt: number | undefined
) {
  const now = yield* Clock.currentTimeMillis
  const safetyAt = now + safetyIntervalMs
  const target =
    dueAt === undefined ? safetyAt : Math.min(safetyAt, Math.max(dueAt, now + MIN_RETRY_WAIT_MS))
  while (!channel.runNow) {
    const waitMs = target - (yield* Clock.currentTimeMillis)
    if (waitMs <= 0) return
    yield* Effect.raceFirst(Queue.take(channel.signal), timerSleep(waitMs))
  }
})

export const makeDeliveryScheduler: Effect.Effect<DeliverySchedulerService> = Effect.gen(
  function* () {
    const channels = new Map<OutboxKey, WakeChannel>()
    for (const key of Object.values(DELIVERY_OUTBOX)) {
      channels.set(key, { signal: yield* Queue.sliding<void>(1), runNow: false })
    }

    const channelOf = (key: OutboxKey): WakeChannel => {
      const channel = channels.get(key)
      if (channel === undefined) throw new Error(`Unknown delivery outbox key: ${key}`)
      return channel
    }

    const notify: DeliverySchedulerService["notify"] = (key) =>
      Effect.suspend(() => {
        const channel = channelOf(key)
        channel.runNow = true
        return Queue.offer(channel.signal, undefined).pipe(Effect.asVoid)
      })

    const loop = <E, R>(
      key: OutboxKey,
      name: string,
      pass: Effect.Effect<number | undefined, E, R>,
      options?: DeliveryScheduleOptions
    ): Effect.Effect<void, never, R | Scope.Scope> => {
      const safetyIntervalMs = options?.safetyIntervalMs ?? DEFAULT_DELIVERY_SAFETY_INTERVAL_MS
      const channel = channelOf(key)
      const guarded = pass.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Delivery pass failed; rows stay pending", {
                outbox: name,
                cause
              }).pipe(
                Effect.andThen(Clock.currentTimeMillis),
                Effect.map((now) => now + outboxRetryDelayMs(1))
              )
        )
      )
      const worker = Effect.gen(function* () {
        while (true) {
          channel.runNow = false
          const dueAt = yield* guarded
          yield* waitForNextPass(channel, safetyIntervalMs, dueAt)
        }
      })
      return Effect.forkScoped(worker).pipe(Effect.asVoid)
    }

    const register: DeliverySchedulerService["register"] = (key, outbox, options) =>
      loop(key, outbox.name, drainOutboxToIdle(outbox), options)

    const registerTask: DeliverySchedulerService["registerTask"] = (key, name, run, options) =>
      loop(key, name, run, options)

    return { notify, register, registerTask }
  }
)

const defaultDeliveryScheduler: DeliverySchedulerService = {
  notify: () => Effect.void,
  register: (key, outbox, options) =>
    Effect.flatMap(makeDeliveryScheduler, (scheduler) => scheduler.register(key, outbox, options)),
  registerTask: (key, name, run, options) =>
    Effect.flatMap(makeDeliveryScheduler, (scheduler) =>
      scheduler.registerTask(key, name, run, options)
    )
}

export const isDefaultDeliveryScheduler = (scheduler: DeliverySchedulerService): boolean =>
  scheduler === defaultDeliveryScheduler

export const DeliveryScheduler = Context.Reference<DeliverySchedulerService>(
  "@arden-hq/server/runtime/DeliveryScheduler",
  {
    defaultValue: () => defaultDeliveryScheduler
  }
)

export const deliverySchedulerLayer: Layer.Layer<never> = Layer.effect(
  DeliveryScheduler,
  makeDeliveryScheduler
)

export const notifyDeliveryAfterCommit = Effect.fn("DeliveryScheduler.notifyAfterCommit")(
  function* (key: OutboxKey) {
    const scheduler = yield* DeliveryScheduler
    const notify = scheduler.notify(key)
    const unit = yield* Effect.serviceOption(UnitOfWork)
    if (Option.isSome(unit)) {
      yield* unit.value.afterCommit(notify)
      return
    }
    yield* notify
  }
)
