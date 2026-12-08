import { APPLE_APP_MODE } from "@arden-hq/protocol/apple-apps"
import { MCP_PRESET_ID } from "@arden-hq/protocol/mcp"
import {
  SIGNAL_ERROR_KIND,
  SIGNAL_SOURCE,
  SIGNAL_SOURCES,
  SIGNAL_SOURCE_IDS,
  type SignalSource
} from "@arden-hq/protocol/signals"
import { backoffDelayMs } from "@arden-hq/std/retry"
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Scope,
  Semaphore,
  Stream
} from "effect"
import type { PowerHost } from "../config/options.js"
import { GoogleConnections } from "../google/service.js"
import { timerSleep } from "../lib/timer-sleep.js"
import { McpConnections } from "../mcp/service.js"
import { AppleAppsStore } from "../persistence/apple-apps/store.js"
import { AutomationTriggers } from "../persistence/automations/triggers.js"
import { CONNECTION_ITEM_KEEP_DAYS, ConnectionItemStore } from "../persistence/connections/store.js"
import { SignalSwitchStore } from "../persistence/connections/switches.js"
import { iso } from "../runtime/clock.js"
import {
  applyJitter,
  SignalFetchError,
  type AppleMessagesReader,
  type SignalAdapterDeps,
  type SignalSourceAdapter,
  type SignalTarget
} from "./adapter.js"
import { invalidateWatchedCalendarsCache } from "./adapters/calendar.js"
import { makeArdenAppleMessagesReader } from "./adapters/imessage.js"
import { SignalWakeBus } from "./control.js"
import { SIGNAL_ADAPTERS } from "./registry.js"

const REMOTE_CONCURRENCY = 4
const RATE_LIMIT_BUFFER_MS = 10_000
const MIN_SLEEP_MS = 1_000
const MAX_HAS_MORE_PAGES = 5
const DEFAULT_STARTUP_DELAY_MS = 5_000
const DEFAULT_WAKE_SETTLE_MS = 15_000
const DEFAULT_WAKE_STAGGER_MS = 1_500

type SourceWakeReason =
  | "manual_poll"
  | "switch_changed"
  | "connection_changed"
  | "power_resume"
  | "local_change"

const parseMs = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

const isCircuitPaused = (errorKind: string | undefined): boolean =>
  errorKind === SIGNAL_ERROR_KIND.auth || errorKind === SIGNAL_ERROR_KIND.permission

const PRESET_TO_SOURCE: Readonly<Record<string, SignalSource>> = {
  [MCP_PRESET_ID.github]: SIGNAL_SOURCE.github,
  [MCP_PRESET_ID.gitlab]: SIGNAL_SOURCE.gitlab,
  [MCP_PRESET_ID.linear]: SIGNAL_SOURCE.linear,
  [MCP_PRESET_ID.sentry]: SIGNAL_SOURCE.sentry,
  [MCP_PRESET_ID.vercel]: SIGNAL_SOURCE.vercel,
  [MCP_PRESET_ID.stripe]: SIGNAL_SOURCE.stripe
}

const sourceForPreset = (presetId: string | undefined): SignalSource | undefined =>
  presetId === undefined ? undefined : PRESET_TO_SOURCE[presetId]

export interface SignalRuntimeOptions {
  readonly power: PowerHost | undefined
  readonly appleMessages?: AppleMessagesReader
  readonly adapters?: { readonly [S in SignalSource]: SignalSourceAdapter<S> }
  readonly fetch?: typeof globalThis.fetch
  readonly random?: () => number
  readonly startupDelayMs?: number
  readonly wakeSettleMs?: number
  readonly wakeStaggerMs?: number
}

export const signalRuntimeLayer = (
  options: SignalRuntimeOptions
): Layer.Layer<
  never,
  never,
  | ConnectionItemStore
  | SignalSwitchStore
  | AppleAppsStore
  | SignalWakeBus
  | AutomationTriggers
  | GoogleConnections
  | McpConnections
> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ConnectionItemStore
      const switches = yield* SignalSwitchStore
      const appleApps = yield* AppleAppsStore
      const wakeBus = yield* SignalWakeBus
      const triggers = yield* AutomationTriggers
      const google = yield* GoogleConnections
      const mcp = yield* McpConnections
      const scope = yield* Scope.Scope
      const adapters = options.adapters ?? SIGNAL_ADAPTERS
      const random = options.random ?? Math.random
      const startupDelayMs = options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS
      const wakeSettleMs = options.wakeSettleMs ?? DEFAULT_WAKE_SETTLE_MS
      const wakeStaggerMs = options.wakeStaggerMs ?? DEFAULT_WAKE_STAGGER_MS

      const deps: SignalAdapterDeps = {
        google,
        mcp,
        store,
        appleMessages:
          options.appleMessages ??
          makeArdenAppleMessagesReader({
            isAllowed: () =>
              appleApps.modes().pipe(
                Effect.map((modes) => modes.messages !== APPLE_APP_MODE.off),
                Effect.orElseSucceed(() => false)
              )
          }),
        fetch: options.fetch ?? globalThis.fetch
      }

      const remoteSemaphore = yield* Semaphore.make(REMOTE_CONCURRENCY)
      const publishQueue = yield* Queue.dropping<"publish">(1)
      const powerQueue = yield* Queue.unbounded<"sleep" | "resume">()
      const activeRemoteFibers = new Set<Fiber.Fiber<unknown, unknown>>()
      const sourceQueues = new Map<SignalSource, Queue.Queue<SourceWakeReason>>()
      for (const source of SIGNAL_SOURCE_IDS) {
        sourceQueues.set(source, yield* Queue.unbounded<SourceWakeReason>())
      }

      let powerState: "awake" | "asleep" | "settling" = "awake"
      let wakeSettleFiber: Fiber.Fiber<void, never> | undefined

      const notifySource = (source: SignalSource, reason: SourceWakeReason): void => {
        const queue = sourceQueues.get(source)
        if (queue !== undefined) Queue.offerUnsafe(queue, reason)
      }

      const wakeOrder: ReadonlyArray<SignalSource> = [
        ...SIGNAL_SOURCE_IDS.filter((source) => adapters[source].policy.transport === "local"),
        ...SIGNAL_SOURCE_IDS.filter((source) => adapters[source].policy.transport === "remote")
      ]

      const unsubscribePower = options.power?.onSleep((isAsleep) => {
        Queue.offerUnsafe(powerQueue, isAsleep ? "sleep" : "resume")
      })
      const unsubscribeConnected = mcp.onConnected(({ presetId }) => {
        const source = sourceForPreset(presetId)
        if (source !== undefined) notifySource(source, "connection_changed")
      })

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribePower?.()
          unsubscribeConnected()
        })
      )

      const runPublishCycle = triggers.publishConnectionItems().pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("Connection item event publication failed", cause)
        )
      )

      Queue.offerUnsafe(publishQueue, "publish")
      yield* Effect.forkScoped(
        Queue.take(publishQueue).pipe(Effect.andThen(runPublishCycle), Effect.forever)
      )

      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            const transition = yield* Queue.take(powerQueue)
            if (transition === "sleep") {
              powerState = "asleep"
              if (wakeSettleFiber !== undefined) {
                const pending = wakeSettleFiber
                wakeSettleFiber = undefined
                yield* Fiber.interrupt(pending)
              }
              const running = [...activeRemoteFibers]
              activeRemoteFibers.clear()
              yield* Effect.forEach(running, (fiber) => Fiber.interrupt(fiber), {
                concurrency: "unbounded",
                discard: true
              })
              return
            }
            if (powerState !== "asleep" || wakeSettleFiber !== undefined) return
            powerState = "settling"
            wakeSettleFiber = yield* Effect.forkIn(
              Effect.gen(function* () {
                if (wakeSettleMs > 0) yield* timerSleep(Duration.millis(wakeSettleMs))
                if (powerState !== "settling") return
                invalidateWatchedCalendarsCache()
                powerState = "awake"
                for (const [index, source] of wakeOrder.entries()) {
                  if (powerState !== "awake") break
                  if (index > 0 && wakeStaggerMs > 0) {
                    yield* timerSleep(Duration.millis(wakeStaggerMs))
                  }
                  if (powerState === "awake") notifySource(source, "power_resume")
                }
              }).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    wakeSettleFiber = undefined
                  })
                )
              ),
              scope
            )
          })
        )
      )

      yield* Effect.forkScoped(
        Stream.runForEach(wakeBus.stream, (event) =>
          Effect.sync(() => {
            switch (event.kind) {
              case "manual_poll":
                if (event.source === SIGNAL_SOURCE.calendar) invalidateWatchedCalendarsCache()
                notifySource(event.source, "manual_poll")
                return
              case "switch_changed":
                notifySource(event.source, "switch_changed")
                return
              case "connection_changed":
                notifySource(event.source, "connection_changed")
                return
              case "power_resume":
                for (const source of wakeOrder) notifySource(source, "power_resume")
                return
            }
          })
        )
      )

      yield* Effect.forkScoped(
        Stream.runForEach(switches.changes, (change) =>
          Effect.sync(() => {
            if (change.signalSource !== undefined) {
              notifySource(change.signalSource, "switch_changed")
            }
          })
        )
      )

      const runWithDeadline = Effect.fn("Signals.runtime.runWithDeadline")(function* <A>(
        source: SignalSource,
        adapter: SignalSourceAdapter,
        effect: Effect.Effect<A, SignalFetchError>
      ) {
        const guarded = effect.pipe(
          Effect.timeoutOption(Duration.millis(adapter.policy.cycleDeadlineMs)),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new SignalFetchError({
                    source,
                    kind: SIGNAL_ERROR_KIND.timeout,
                    publicMessage: `${SIGNAL_SOURCES[source].label} sync timed out`
                  })
                ),
              onSome: Effect.succeed
            })
          )
        )
        const runWithPermit =
          adapter.policy.transport === "remote" ? remoteSemaphore.withPermit(guarded) : guarded
        if (adapter.policy.transport !== "remote") {
          return Option.some(yield* runWithPermit)
        }
        const fiber = yield* Effect.forkChild(runWithPermit)
        activeRemoteFibers.add(fiber)
        const exit = yield* Fiber.await(fiber).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              activeRemoteFibers.delete(fiber)
            })
          )
        )
        if (Exit.isSuccess(exit)) return Option.some(exit.value)
        if (powerState !== "awake") return Option.none()
        return yield* Effect.failCause(exit.cause)
      })

      const recordPollFailure = Effect.fn("Signals.runtime.recordFailure")(function* (
        source: SignalSource,
        adapter: SignalSourceAdapter,
        target: SignalTarget,
        previousFailures: number,
        error: SignalFetchError
      ) {
        const afterMs = yield* Clock.currentTimeMillis
        const failures = previousFailures + 1
        let nextPollAt: string | undefined
        if (!isCircuitPaused(error.kind)) {
          const delay =
            error.kind === SIGNAL_ERROR_KIND.rateLimit
              ? Math.max(
                  adapter.policy.minBackoffMs,
                  (error.retryAfterMs ?? adapter.policy.minBackoffMs) + RATE_LIMIT_BUFFER_MS
                )
              : backoffDelayMs(
                  {
                    initialMs: adapter.policy.minBackoffMs,
                    maxMs: adapter.policy.maxBackoffMs,
                    jitter: adapter.policy.jitter
                  },
                  failures,
                  random()
                )
          nextPollAt = iso(afterMs + delay)
        }
        yield* store.recordFailure({
          source,
          account: target.cursorAccount,
          error: error.publicMessage,
          errorKind: error.kind,
          consecutiveFailures: failures,
          nextPollAt,
          ...(error.kind === SIGNAL_ERROR_KIND.rateLimit && nextPollAt !== undefined
            ? { pollAfter: nextPollAt }
            : {})
        })
        yield* Effect.logWarning("Signal source poll failed", {
          source,
          account: target.cursorAccount,
          kind: error.kind,
          failures,
          message: error.publicMessage
        })
        return Option.none()
      })

      const selectAttempt = (
        adapter: SignalSourceAdapter,
        target: SignalTarget,
        cursorRow: Parameters<SignalSourceAdapter["poll"]>[2] | undefined
      ) => {
        if (cursorRow === undefined || cursorRow.lastFetchedAt === undefined) {
          return { effect: adapter.baseline(deps, target, "initial"), ranBaseline: true }
        }
        if (cursorRow.needsBaseline) {
          return { effect: adapter.baseline(deps, target, "reenable"), ranBaseline: true }
        }
        return { effect: adapter.poll(deps, target, cursorRow), ranBaseline: false }
      }

      const pollTarget = Effect.fn("Signals.runtime.pollTarget")(function* (
        source: SignalSource,
        adapter: SignalSourceAdapter,
        target: SignalTarget,
        flags: { readonly manualWake: boolean; readonly connectionChanged: boolean }
      ) {
        for (let page = 0; page < MAX_HAS_MORE_PAGES; page += 1) {
          if (powerState !== "awake" && adapter.policy.transport === "remote") return
          const cursorRow = yield* store.cursor(source, target.cursorAccount)
          if (
            page === 0 &&
            isCircuitPaused(cursorRow?.lastErrorKind) &&
            !flags.manualWake &&
            !flags.connectionChanged
          ) {
            return
          }
          const nowMs = yield* Clock.currentTimeMillis
          const dueMs = parseMs(cursorRow?.nextPollAt) ?? parseMs(cursorRow?.pollAfter)
          const pendingReenable =
            (cursorRow?.needsBaseline ?? false) && (cursorRow?.consecutiveFailures ?? 0) === 0
          if (
            page === 0 &&
            dueMs !== undefined &&
            dueMs > nowMs &&
            !flags.manualWake &&
            !pendingReenable
          ) {
            return
          }

          const { effect: attempt, ranBaseline } = selectAttempt(adapter, target, cursorRow)

          const outcomeOption = yield* runWithDeadline(source, adapter, attempt).pipe(
            Effect.matchEffect({
              onFailure: (error) =>
                recordPollFailure(
                  source,
                  adapter,
                  target,
                  cursorRow?.consecutiveFailures ?? 0,
                  error
                ),
              onSuccess: Effect.succeed
            })
          )

          if (Option.isNone(outcomeOption)) return
          const outcome = outcomeOption.value
          const afterMs = yield* Clock.currentTimeMillis
          const baseDelay = applyJitter(
            adapter.policy.baseIntervalMs,
            adapter.policy.jitter,
            random
          )
          const pollAfterMs = parseMs(outcome.pollAfter)
          const nextPollMs = Math.max(afterMs + baseDelay, pollAfterMs ?? 0)
          const saved = yield* store.saveFetch({
            source,
            account: target.cursorAccount,
            cursor: outcome.cursor,
            pollAfter: outcome.pollAfter,
            since: outcome.since,
            nextPollAt: iso(nextPollMs),
            advanceWatchedFrom: ranBaseline,
            items: outcome.items
          })
          if (saved.inserted > 0) Queue.offerUnsafe(publishQueue, "publish")
          if (outcome.hasMore !== true || ranBaseline) return
        }
      })

      const runSourceLoop = Effect.fn("Signals.runtime.runSourceLoop")(function* (
        source: SignalSource,
        index: number
      ) {
        const adapter = adapters[source]
        const queue = sourceQueues.get(source)
        if (queue === undefined) return
        let watchScope: Scope.Closeable | undefined

        const closeWatch = Effect.gen(function* () {
          if (watchScope === undefined) return
          const current = watchScope
          watchScope = undefined
          yield* Scope.close(current, Exit.void)
        })

        const ensureWatch = Effect.gen(function* () {
          if (adapter.watch === undefined || watchScope !== undefined) return
          const created = yield* Scope.make()
          watchScope = created
          yield* Effect.forkIn(
            adapter.watch(deps, () => notifySource(source, "local_change")),
            created
          )
        })

        yield* Effect.addFinalizer(() => closeWatch)

        const initialDelay = startupDelayMs > 0 ? startupDelayMs + index * 1_000 : 0
        if (initialDelay > 0) {
          yield* Effect.raceFirst(Queue.take(queue), timerSleep(Duration.millis(initialDelay)))
        }

        let manualWake = false
        let connectionChanged = false

        const absorbReasons = (reasons: ReadonlyArray<SourceWakeReason>): void => {
          for (const reason of reasons) {
            if (reason === "manual_poll") manualWake = true
            if (reason === "connection_changed") connectionChanged = true
          }
        }

        while (true) {
          const drained = yield* Queue.clear(queue)
          absorbReasons(drained)

          if (powerState !== "awake" && adapter.policy.transport === "remote") {
            const reason = yield* Queue.take(queue)
            absorbReasons([reason])
            continue
          }

          const active = yield* switches
            .isSourceActive(source)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not read signal switch state", { source, cause }).pipe(
                  Effect.as(false)
                )
              )
            )
          if (!active) {
            yield* closeWatch
            manualWake = false
            connectionChanged = false
            const reason = yield* Queue.take(queue)
            absorbReasons([reason])
            continue
          }

          yield* ensureWatch

          const targets = yield* adapter.listTargets(deps).pipe(
            Effect.timeoutOption(Duration.millis(adapter.policy.requestTimeoutMs)),
            Effect.map(Option.getOrElse((): ReadonlyArray<SignalTarget> => [])),
            Effect.catchCause((cause) =>
              Effect.logWarning("Signal target listing failed", { source, cause }).pipe(
                Effect.as([] as ReadonlyArray<SignalTarget>)
              )
            )
          )

          const enabledTargets: Array<SignalTarget> = []
          for (const target of targets) {
            const enabled = yield* switches
              .isEventEnabled(adapter.eventType, target.accountKey)
              .pipe(Effect.orElseSucceed(() => false))
            if (enabled) enabledTargets.push(target)
          }

          if (enabledTargets.length === 0) {
            manualWake = false
            connectionChanged = false
            const waitMs = applyJitter(adapter.policy.baseIntervalMs, adapter.policy.jitter, random)
            const woke = yield* Effect.raceFirst(
              Queue.take(queue).pipe(Effect.map(Option.some)),
              timerSleep(Duration.millis(waitMs)).pipe(Effect.as(Option.none<SourceWakeReason>()))
            )
            if (Option.isSome(woke)) absorbReasons([woke.value])
            continue
          }

          const flags = { manualWake, connectionChanged }
          manualWake = false
          connectionChanged = false

          yield* Effect.forEach(
            enabledTargets,
            (target) =>
              pollTarget(source, adapter, target, flags).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Signal target cycle failed", {
                    source,
                    account: target.cursorAccount,
                    cause
                  })
                )
              ),
            { concurrency: adapter.policy.maxTargetConcurrency, discard: true }
          )

          if (powerState !== "awake" && adapter.policy.transport === "remote") continue

          const nowMs = yield* Clock.currentTimeMillis
          let earliestNextMs: number | undefined
          let hasActiveTarget = false
          for (const target of enabledTargets) {
            const cursor = yield* store
              .cursor(source, target.cursorAccount)
              .pipe(Effect.orElseSucceed(() => undefined))
            if (isCircuitPaused(cursor?.lastErrorKind) && cursor?.nextPollAt === undefined) {
              continue
            }
            hasActiveTarget = true
            const nextMs =
              parseMs(cursor?.nextPollAt) ??
              parseMs(cursor?.pollAfter) ??
              nowMs + adapter.policy.baseIntervalMs
            earliestNextMs =
              earliestNextMs === undefined ? nextMs : Math.min(earliestNextMs, nextMs)
          }

          if (!hasActiveTarget) {
            const reason = yield* Queue.take(queue)
            absorbReasons([reason])
            continue
          }

          const rawSleep =
            earliestNextMs === undefined ? adapter.policy.baseIntervalMs : earliestNextMs - nowMs
          const sleepMs = Math.min(adapter.policy.maxBackoffMs, Math.max(MIN_SLEEP_MS, rawSleep))
          const woke = yield* Effect.raceFirst(
            Queue.take(queue).pipe(Effect.map(Option.some)),
            timerSleep(Duration.millis(sleepMs)).pipe(Effect.as(Option.none<SourceWakeReason>()))
          )
          if (Option.isSome(woke)) absorbReasons([woke.value])
        }
      })

      for (const [index, source] of SIGNAL_SOURCE_IDS.entries()) {
        yield* Effect.forkScoped(
          runSourceLoop(source, index).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Signal source fiber stopped unexpectedly", { source, cause })
            )
          )
        )
      }

      const pruneCycle = Effect.gen(function* () {
        const before = DateTime.formatIso(
          DateTime.subtract(yield* DateTime.now, { days: CONNECTION_ITEM_KEEP_DAYS })
        )
        yield* store.prune(before)
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Old items could not be removed", cause))
      )

      yield* Effect.forkScoped(
        timerSleep("24 hours").pipe(Effect.andThen(pruneCycle), Effect.forever)
      )
    })
  )
