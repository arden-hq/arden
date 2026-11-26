import { Cause, Clock, Context, Effect, Layer, Option, Queue, type Scope } from "effect"
import { timerSleep } from "../lib/timer-sleep.js"
import { UnitOfWork } from "../persistence/unit-of-work.js"
import { drainOutboxWithStats, outboxRetryDelayMs, type Outbox } from "./outbox.js"

export const DELIVERY_OUTBOX = {
  workArrivals: "work_arrivals",
  revokedRuns: "revoked_runs",
  scriptResults: "script_results",
  communication: "communication",
  posts: "posts"
} as const

export type OutboxKey = (typeof DELIVERY_OUTBOX)[keyof typeof DELIVERY_OUTBOX]

const DEFAULT_DELIVERY_SAFETY_INTERVAL_MS = 30_000
const MIN_RETRY_WAIT_MS = 50

interface DeliveryScheduleOptions {
  readonly safetyIntervalMs?: number
}

export interface DeliverySchedulerService {
  readonly notify: (key: OutboxKey) => Effect.Effect<void>
  readonly scheduleAt: (key: OutboxKey, delayMs: number) => Effect.Effect<void>
  readonly register: <Row, E, R>(
    key: OutboxKey,
    outbox: Outbox<Row, E, R>,
    options?: DeliveryScheduleOptions
  ) => Effect.Effect<void, never, R | Scope.Scope>
  readonly registerTask: <E, R>(
    key: OutboxKey,
    name: string,
    run: Effect.Effect<number | void, E, R>,
    options?: DeliveryScheduleOptions
  ) => Effect.Effect<void, never, R | Scope.Scope>
}

interface WakeChannel {
  readonly signal: Queue.Queue<void>
  runNow: boolean
  scheduledAt: number | undefined
}

const waitForNextPass = Effect.fn("DeliveryScheduler.waitForNextPass")(function* (
  channel: WakeChannel,
  safetyIntervalMs: number,
  retryDelayMs: number | undefined
) {
  const now = yield* Clock.currentTimeMillis
  if (retryDelayMs !== undefined) {
    const retryAt = now + Math.max(MIN_RETRY_WAIT_MS, retryDelayMs)
    if (channel.scheduledAt === undefined || retryAt < channel.scheduledAt) {
      channel.scheduledAt = retryAt
    }
  }
  const safetyAt = now + safetyIntervalMs
  while (true) {
    if (channel.runNow) {
      channel.runNow = false
      return
    }
    const current = yield* Clock.currentTimeMillis
    const target =
      channel.scheduledAt === undefined ? safetyAt : Math.min(safetyAt, channel.scheduledAt)
    const waitMs = target - current
    if (waitMs <= 0) {
      if (channel.scheduledAt !== undefined && channel.scheduledAt <= current) {
        channel.scheduledAt = undefined
      }
      return
    }
    const woke = yield* Effect.raceFirst(
      Queue.take(channel.signal).pipe(Effect.as(true)),
      timerSleep(waitMs).pipe(Effect.as(false))
    )
    if (!woke) {
      const afterSleep = yield* Clock.currentTimeMillis
      if (channel.scheduledAt !== undefined && channel.scheduledAt <= afterSleep) {
        channel.scheduledAt = undefined
      }
      return
    }
  }
})

export const makeDeliveryScheduler: Effect.Effect<DeliverySchedulerService> = Effect.gen(
  function* () {
    const channels = new Map<OutboxKey, WakeChannel>()
    for (const key of Object.values(DELIVERY_OUTBOX)) {
      channels.set(key, {
        signal: yield* Queue.sliding<void>(1),
        runNow: false,
        scheduledAt: undefined
      })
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

    const scheduleAt: DeliverySchedulerService["scheduleAt"] = (key, delayMs) =>
      delayMs <= 0
        ? notify(key)
        : Effect.gen(function* () {
            const channel = channelOf(key)
            const target = (yield* Clock.currentTimeMillis) + delayMs
            if (channel.scheduledAt === undefined || target < channel.scheduledAt) {
              channel.scheduledAt = target
              yield* Queue.offer(channel.signal, undefined)
            }
          })

    const loop = <R>(
      key: OutboxKey,
      pass: Effect.Effect<number | undefined, never, R>,
      options?: DeliveryScheduleOptions
    ): Effect.Effect<void, never, R | Scope.Scope> => {
      const safetyIntervalMs = options?.safetyIntervalMs ?? DEFAULT_DELIVERY_SAFETY_INTERVAL_MS
      const channel = channelOf(key)
      const worker = Effect.gen(function* () {
        while (true) {
          channel.runNow = false
          const retryDelayMs = yield* pass
          yield* waitForNextPass(channel, safetyIntervalMs, retryDelayMs)
        }
      })
      return Effect.forkScoped(worker).pipe(Effect.asVoid)
    }

    const register: DeliverySchedulerService["register"] = (key, outbox, options) =>
      loop(
        key,
        drainOutboxWithStats(outbox).pipe(
          Effect.map((result) => result.minRetryDelayMs),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Outbox drain failed; rows stay pending", {
                  outbox: outbox.name,
                  cause
                }).pipe(Effect.as<number | undefined>(outboxRetryDelayMs(1)))
          )
        ),
        options
      )

    const registerTask: DeliverySchedulerService["registerTask"] = (key, name, run, options) =>
      loop(
        key,
        run.pipe(
          Effect.as<number | undefined>(undefined),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Scheduled delivery task failed", {
                  outbox: name,
                  cause
                }).pipe(Effect.as<number | undefined>(outboxRetryDelayMs(1)))
          )
        ),
        options
      )

    return {
      notify,
      scheduleAt,
      register,
      registerTask
    }
  }
)

const defaultDeliveryScheduler: DeliverySchedulerService = {
  notify: () => Effect.void,
  scheduleAt: () => Effect.void,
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
  function* (key: OutboxKey, options?: { readonly delayMs?: number }) {
    const scheduler = yield* DeliveryScheduler
    const notify =
      options?.delayMs === undefined
        ? scheduler.notify(key)
        : scheduler.scheduleAt(key, options.delayMs)
    const unit = yield* Effect.serviceOption(UnitOfWork)
    if (Option.isSome(unit)) {
      yield* unit.value.afterCommit(notify)
      return
    }
    yield* notify
  }
)
