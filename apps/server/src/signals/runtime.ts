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
  Deferred,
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
import { APPLE_APPS_SERVER_NAME } from "../mcp/apple-apps.js"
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
const MAX_PUBLISH_BATCHES = 100
const PUBLISH_RETRY_DELAY_MS = 5_000
const DEFAULT_STARTUP_DELAY_MS = 5_000
const DEFAULT_WAKE_SETTLE_MS = 15_000
const DEFAULT_WAKE_STAGGER_MS = 1_500
const CONNECTION_ITEMS_CURSOR_REF = {
  eventType: "email.received" as const,
  source: "connection_items"
}

type SourceWakeReason =
  | "manual_poll"
  | "switch_changed"
  | "connection_changed"
  | "power_resume"
  | "local_change"

interface SourceWakeItem {
  readonly reason: SourceWakeReason
  readonly done?: Deferred.Deferred<void>
}

const parseMs = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

const isCircuitPaused = (errorKind: string | undefined): boolean =>
  errorKind === SIGNAL_ERROR_KIND.auth ||
  errorKind === SIGNAL_ERROR_KIND.permission ||
  errorKind === SIGNAL_ERROR_KIND.unavailable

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
            readModes: () => appleApps.modes().pipe(Effect.orElseSucceed(() => undefined)),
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
      const sourceQueues = new Map<SignalSource, Queue.Queue<SourceWakeItem>>()
      for (const source of SIGNAL_SOURCE_IDS) {
        sourceQueues.set(source, yield* Queue.unbounded<SourceWakeItem>())
      }

      yield* wakeBus.attachRuntime()

      let powerState: "awake" | "asleep" | "settling" = "awake"
      let wakeSettleFiber: Fiber.Fiber<void, never> | undefined
      let publishRetryScheduled = false

      const notifySource = (
        source: SignalSource,
        reason: SourceWakeReason,
        done?: Deferred.Deferred<void>
      ): void => {
        const queue = sourceQueues.get(source)
        if (queue !== undefined) {
          Queue.offerUnsafe(queue, done === undefined ? { reason } : { reason, done })
        } else if (done !== undefined) {
          Deferred.doneUnsafe(done, Exit.void)
        }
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
      const unsubscribeMcpChanged =
        "onChanged" in mcp && typeof mcp.onChanged === "function"
          ? mcp.onChanged((name) => {
              if (name === APPLE_APPS_SERVER_NAME) {
                notifySource(SIGNAL_SOURCE.imessage, "connection_changed")
              }
            })
          : undefined
      const unsubscribeGoogle =
        "onConnected" in google && typeof google.onConnected === "function"
          ? google.onConnected((service) => {
              if (service === "gmail") {
                notifySource(SIGNAL_SOURCE.gmail, "connection_changed")
              } else if (service === "calendar") {
                invalidateWatchedCalendarsCache()
                notifySource(SIGNAL_SOURCE.calendar, "connection_changed")
              }
            })
          : undefined

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribePower?.()
          unsubscribeConnected()
          unsubscribeMcpChanged?.()
          unsubscribeGoogle?.()
        })
      )

      const schedulePublishRetry = Effect.gen(function* () {
        if (publishRetryScheduled) return
        publishRetryScheduled = true
        yield* Effect.forkIn(
          timerSleep(Duration.millis(PUBLISH_RETRY_DELAY_MS)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                publishRetryScheduled = false
                Queue.offerUnsafe(publishQueue, "publish")
              })
            ),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                publishRetryScheduled = false
              })
            )
          ),
          scope
        )
      })

      const runPublishCycle = Effect.gen(function* () {
        const canReadCursor =
          "readSourceCursor" in triggers && typeof triggers.readSourceCursor === "function"
        for (let batch = 0; batch < MAX_PUBLISH_BATCHES; batch += 1) {
          const before = canReadCursor
            ? yield* triggers.readSourceCursor(CONNECTION_ITEMS_CURSOR_REF)
            : undefined
          yield* triggers.publishConnectionItems()
          if (!canReadCursor) return
          const after = yield* triggers.readSourceCursor(CONNECTION_ITEMS_CURSOR_REF)
          if (after === undefined || after === before) return
        }
        Queue.offerUnsafe(publishQueue, "publish")
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Connection item event publication failed", cause).pipe(
            Effect.andThen(schedulePublishRetry)
          )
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
                notifySource(event.source, "manual_poll", event.done)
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
        let pollAfter: string | undefined
        if (!isCircuitPaused(error.kind)) {
          if (error.kind === SIGNAL_ERROR_KIND.rateLimit) {
            const delay = Math.max(
              adapter.policy.minBackoffMs,
              (error.retryAfterMs ?? adapter.policy.minBackoffMs) + RATE_LIMIT_BUFFER_MS
            )
            nextPollAt = iso(afterMs + delay)
            pollAfter = nextPollAt
          } else {
            const backoff = backoffDelayMs(
              {
                initialMs: adapter.policy.minBackoffMs,
                maxMs: adapter.policy.maxBackoffMs,
                jitter: adapter.policy.jitter
              },
              failures,
              random()
            )
            const retryAfterMs = error.retryAfterMs
            const delay = retryAfterMs === undefined ? backoff : Math.max(backoff, retryAfterMs)
            nextPollAt = iso(afterMs + delay)
            if (retryAfterMs !== undefined && retryAfterMs > 0) {
              pollAfter = iso(afterMs + retryAfterMs)
            }
          }
        }
        yield* store.recordFailure({
          source,
          account: target.cursorAccount,
          error: error.publicMessage,
          errorKind: error.kind,
          consecutiveFailures: failures,
          nextPollAt,
          ...(pollAfter === undefined ? {} : { pollAfter })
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

      const startupProbedTargets = new Set<string>()
      const targetProbeKey = (source: SignalSource, cursorAccount: string): string =>
        `${source}:${cursorAccount}`

      const pollTarget = Effect.fn("Signals.runtime.pollTarget")(function* (
        source: SignalSource,
        adapter: SignalSourceAdapter,
        target: SignalTarget,
        flags: {
          readonly manualWake: boolean
          readonly connectionChanged: boolean
        }
      ) {
        for (let page = 0; page < MAX_HAS_MORE_PAGES; page += 1) {
          if (powerState !== "awake" && adapter.policy.transport === "remote") return
          const cursorRow = yield* store.cursor(source, target.cursorAccount)
          const probeKey = targetProbeKey(source, target.cursorAccount)
          const recoverUnavailableOnStartup =
            page === 0 &&
            cursorRow?.lastErrorKind === SIGNAL_ERROR_KIND.unavailable &&
            !startupProbedTargets.has(probeKey)
          if (
            page === 0 &&
            isCircuitPaused(cursorRow?.lastErrorKind) &&
            !flags.manualWake &&
            !flags.connectionChanged &&
            !recoverUnavailableOnStartup
          ) {
            return
          }
          const nowMs = yield* Clock.currentTimeMillis
          const vendorCooldownMs = adapter.policy.respectsRetryAfter
            ? parseMs(cursorRow?.pollAfter)
            : undefined
          if (page === 0 && vendorCooldownMs !== undefined && vendorCooldownMs > nowMs) {
            return
          }
          const dueMs = parseMs(cursorRow?.nextPollAt)
          const pendingReenable =
            (cursorRow?.needsBaseline ?? false) && (cursorRow?.consecutiveFailures ?? 0) === 0
          if (
            page === 0 &&
            dueMs !== undefined &&
            dueMs > nowMs &&
            !flags.manualWake &&
            !pendingReenable &&
            !recoverUnavailableOnStartup
          ) {
            return
          }

          const { effect: attempt, ranBaseline } = recoverUnavailableOnStartup
            ? {
                effect: adapter.baseline(
                  deps,
                  target,
                  cursorRow?.lastFetchedAt === undefined ? "initial" : "reenable"
                ),
                ranBaseline: true
              }
            : selectAttempt(adapter, target, cursorRow)

          const outcomeOption = yield* runWithDeadline(source, adapter, attempt).pipe(
            Effect.matchEffect({
              onFailure: (error) =>
                recordPollFailure(
                  source,
                  adapter,
                  target,
                  cursorRow?.consecutiveFailures ?? 0,
                  error
                ).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      startupProbedTargets.add(probeKey)
                    })
                  )
                ),
              onSuccess: Effect.succeed
            })
          )

          if (Option.isNone(outcomeOption)) return
          startupProbedTargets.add(probeKey)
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
            expectedNeedsBaseline: cursorRow?.needsBaseline ?? false,
            expectedWatchedFrom: cursorRow?.watchedFrom,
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

        const pendingManualDones: Array<Deferred.Deferred<void>> = []

        const completeManualDones = (dones: ReadonlyArray<Deferred.Deferred<void>>): void => {
          for (const done of dones) Deferred.doneUnsafe(done, Exit.void)
        }

        yield* Effect.addFinalizer(() =>
          closeWatch.pipe(
            Effect.andThen(
              Effect.sync(() => {
                completeManualDones(pendingManualDones.splice(0))
              })
            )
          )
        )

        let manualWake = false
        let connectionChanged = false

        const absorbReasons = (items: ReadonlyArray<SourceWakeItem>): void => {
          for (const item of items) {
            if (item.reason === "manual_poll") manualWake = true
            if (item.reason === "connection_changed") connectionChanged = true
            if (item.done !== undefined) pendingManualDones.push(item.done)
          }
        }

        const initialDelay = startupDelayMs > 0 ? startupDelayMs + index * 1_000 : 0
        if (initialDelay > 0) {
          const earlyWake = yield* Effect.raceFirst(
            Queue.take(queue).pipe(Effect.map(Option.some)),
            timerSleep(Duration.millis(initialDelay)).pipe(Effect.as(Option.none<SourceWakeItem>()))
          )
          if (Option.isSome(earlyWake)) absorbReasons([earlyWake.value])
        }

        while (true) {
          const drained = yield* Queue.clear(queue)
          absorbReasons(drained)

          if (powerState !== "awake" && adapter.policy.transport === "remote") {
            completeManualDones(pendingManualDones.splice(0))
            const item = yield* Queue.take(queue)
            absorbReasons([item])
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
            completeManualDones(pendingManualDones.splice(0))
            const item = yield* Queue.take(queue)
            absorbReasons([item])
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
            completeManualDones(pendingManualDones.splice(0))
            const waitMs = applyJitter(adapter.policy.baseIntervalMs, adapter.policy.jitter, random)
            const woke = yield* Effect.raceFirst(
              Queue.take(queue).pipe(Effect.map(Option.some)),
              timerSleep(Duration.millis(waitMs)).pipe(Effect.as(Option.none<SourceWakeItem>()))
            )
            if (Option.isSome(woke)) absorbReasons([woke.value])
            continue
          }

          const flags = { manualWake, connectionChanged }
          manualWake = false
          connectionChanged = false
          const cycleDones = pendingManualDones.splice(0)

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
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                completeManualDones(cycleDones)
              })
            )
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
            const nextPollMs = parseMs(cursor?.nextPollAt)
            const pollAfterMs = adapter.policy.respectsRetryAfter
              ? parseMs(cursor?.pollAfter)
              : undefined
            const nextMs =
              nextPollMs !== undefined && pollAfterMs !== undefined
                ? Math.max(nextPollMs, pollAfterMs)
                : (nextPollMs ?? pollAfterMs ?? nowMs + adapter.policy.baseIntervalMs)
            earliestNextMs =
              earliestNextMs === undefined ? nextMs : Math.min(earliestNextMs, nextMs)
          }

          if (!hasActiveTarget) {
            const item = yield* Queue.take(queue)
            absorbReasons([item])
            continue
          }

          const sleepNowMs = yield* Clock.currentTimeMillis
          const rawSleep =
            earliestNextMs === undefined
              ? adapter.policy.baseIntervalMs
              : earliestNextMs - sleepNowMs
          const sleepMs = Math.min(adapter.policy.maxBackoffMs, Math.max(MIN_SLEEP_MS, rawSleep))
          const woke = yield* Effect.raceFirst(
            Queue.take(queue).pipe(Effect.map(Option.some)),
            timerSleep(Duration.millis(sleepMs)).pipe(Effect.as(Option.none<SourceWakeItem>()))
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
