import { SIGNAL_ERROR_KIND, SIGNAL_SOURCES, type SignalSource } from "@arden-hq/protocol/signals"
import type { GoogleServiceId } from "@arden-hq/protocol/google"
import { sleep } from "@arden-hq/std/sleep"
import { Clock, Duration, Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import type { PowerHost } from "../src/config/options.js"
import { GoogleConnections } from "../src/google/service.js"
import { McpConnections } from "../src/mcp/service.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationTriggers } from "../src/persistence/automations/triggers.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { SignalSwitchStore } from "../src/persistence/connections/switches.js"
import {
  SignalFetchError,
  type SignalBaselineReason,
  type SignalFetchOutcome,
  type SignalPollPolicy,
  type SignalSourceAdapter
} from "../src/signals/adapter.js"
import { signalsControlLayer, SignalsService } from "../src/signals/control.js"
import { signalRuntimeLayer } from "../src/signals/runtime.js"
import { eventTrigger, newAutomation } from "./fixtures/automation-input.js"
import { partialService } from "./kit.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const basePolicy = (overrides?: Partial<SignalPollPolicy>): SignalPollPolicy => ({
  transport: "remote",
  baseIntervalMs: 60_000,
  requestTimeoutMs: 5_000,
  cycleDeadlineMs: 10_000,
  minBackoffMs: 10_000,
  maxBackoffMs: 300_000,
  jitter: 0,
  respectsRetryAfter: true,
  maxTargetConcurrency: 1,
  ...overrides
})

const makeStubAdapter = <S extends SignalSource>(
  source: S,
  overrides?: Partial<SignalSourceAdapter<S>>
): SignalSourceAdapter<S> => ({
  source,
  eventType: SIGNAL_SOURCES[source].eventType,
  policy: basePolicy(),
  available: () => false,
  listTargets: () => Effect.succeed([]),
  baseline: () =>
    Effect.succeed({ cursor: "c0", since: undefined, pollAfter: undefined, items: [] }),
  poll: () => Effect.succeed({ cursor: "c1", since: undefined, pollAfter: undefined, items: [] }),
  toTriggerEvent: () => undefined,
  resolveUrl: () => undefined,
  openHint: () => undefined,
  sourceListingHint: "",
  ...overrides
})

const makeStubAdapters = (
  overrides: Partial<{ readonly [S in SignalSource]: Partial<SignalSourceAdapter<S>> }>
): { readonly [S in SignalSource]: SignalSourceAdapter<S> } => ({
  gmail: makeStubAdapter("gmail", overrides.gmail),
  calendar: makeStubAdapter("calendar", overrides.calendar),
  github: makeStubAdapter("github", overrides.github),
  gitlab: makeStubAdapter("gitlab", overrides.gitlab),
  linear: makeStubAdapter("linear", overrides.linear),
  sentry: makeStubAdapter("sentry", overrides.sentry),
  vercel: makeStubAdapter("vercel", overrides.vercel),
  stripe: makeStubAdapter("stripe", overrides.stripe),
  imessage: makeStubAdapter("imessage", overrides.imessage)
})

const stubGoogle = partialService<GoogleConnections["Service"]>("GoogleConnections", {
  list: () => Effect.succeed({ accounts: [], oauthConfigured: false, pendingOAuth: [] })
})

const makeStubMcp = () => {
  const listeners = new Set<
    (server: { readonly presetId: string | undefined; readonly url: string | undefined }) => void
  >()
  const service = partialService<McpConnections["Service"]>("McpConnections", {
    snapshot: () => Effect.succeed([]),
    onConnected: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    github: {
      state: () => Effect.succeed({ connection: { kind: "disconnected" } }),
      connect: () => Effect.die("unused"),
      setReadOnly: () => Effect.die("unused"),
      disconnect: () => Effect.die("unused"),
      token: () => Effect.succeed(undefined)
    }
  })
  return {
    service,
    emitConnected: (presetId: string) => {
      for (const listener of listeners) listener({ presetId, url: undefined })
    }
  }
}

const makePower = () => {
  const listeners = new Set<(asleep: boolean) => void>()
  const power: PowerHost = {
    onSleep: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  return {
    power,
    emitSleep: (asleep: boolean) => {
      for (const listener of listeners) listener(asleep)
    }
  }
}

const waitUntil = Effect.fn("SignalsRuntimeTest.waitUntil")(function* (
  label: string,
  check: Effect.Effect<boolean, unknown>
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (yield* check) return
    yield* Effect.promise(() => sleep(10))
  }
  throw new Error(`Timed out waiting for runtime condition: ${label}`)
})

const adjustAndWaitUntil = Effect.fn("SignalsRuntimeTest.adjustAndWaitUntil")(function* (
  duration: Duration.Input,
  label: string,
  check: Effect.Effect<boolean, unknown>
) {
  yield* TestClock.adjust(duration)
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (yield* check) return
    yield* Effect.promise(() => sleep(10))
    if (attempt > 0 && attempt % 5 === 0) {
      yield* TestClock.adjust("1 second")
    }
  }
  throw new Error(`Timed out waiting for runtime condition: ${label}`)
})

describe("signal runtime supervision, backoff, circuit breaker, and wake coalescing", () => {
  it("isolates a hung source behind cycleDeadlineMs, backs off transient errors, honors Retry-After, and trips circuit breaker on auth errors", async () => {
    const githubCalls: Array<string> = []
    const linearCalls: Array<string> = []
    const gmailCalls: Array<string> = []
    let linearFailMode: "network" | "rate_limit" | "ok" = "network"
    let linearRateLimitAtMs: number | undefined
    let githubAuthFailed = true

    const adapters = makeStubAdapters({
      gmail: {
        policy: basePolicy({ cycleDeadlineMs: 1_000, minBackoffMs: 10_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "a1", cursorAccount: "a1", label: "a1@example.com" }]),
        baseline: () => {
          gmailCalls.push("baseline")
          return Effect.never
        }
      },
      linear: {
        policy: basePolicy({ baseIntervalMs: 60_000, minBackoffMs: 15_000, maxBackoffMs: 300_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "linear", cursorAccount: "linear", label: "Linear" }]),
        baseline: (): Effect.Effect<SignalFetchOutcome, SignalFetchError> => {
          linearCalls.push(`baseline:${linearFailMode}`)
          if (linearFailMode === "network") {
            return Effect.fail(
              new SignalFetchError({
                source: "linear",
                kind: SIGNAL_ERROR_KIND.network,
                publicMessage: "Linear unreachable"
              })
            )
          }
          if (linearFailMode === "rate_limit") {
            return Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) => {
                linearRateLimitAtMs = now
                return Effect.fail(
                  new SignalFetchError({
                    source: "linear",
                    kind: SIGNAL_ERROR_KIND.rateLimit,
                    publicMessage: "Linear rate limited",
                    retryAfterMs: 40_000
                  })
                )
              })
            )
          }
          return Effect.succeed({
            cursor: "lin-1",
            since: "2026-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: []
          })
        }
      },
      github: {
        policy: basePolicy({ baseIntervalMs: 60_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "github", cursorAccount: "github", label: "GitHub" }]),
        baseline: () => {
          githubCalls.push(githubAuthFailed ? "auth_fail" : "ok")
          if (githubAuthFailed) {
            return Effect.fail(
              new SignalFetchError({
                source: "github",
                kind: SIGNAL_ERROR_KIND.auth,
                publicMessage: "GitHub token expired"
              })
            )
          }
          return Effect.succeed({
            cursor: "gh-1",
            since: "2026-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: []
          })
        }
      }
    })

    const mcp = makeStubMcp()
    const { power } = makePower()

    const outcome = await withTempDatabase(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* ConnectionItemStore
          const control = signalsControlLayer().pipe(
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          const runtime = signalRuntimeLayer({
            power,
            adapters,
            startupDelayMs: 0,
            random: () => 0.5
          }).pipe(
            Layer.provide(control),
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          yield* Layer.build(Layer.merge(control, runtime))

          yield* waitUntil(
            "initial attempts",
            Effect.gen(function* () {
              const gh = yield* store.cursor("github", "github")
              const lin = yield* store.cursor("linear", "linear")
              return (
                gmailCalls.length >= 1 &&
                gh?.lastErrorKind === "auth" &&
                lin?.consecutiveFailures === 1
              )
            })
          )

          yield* TestClock.adjust("1500 millis")
          yield* waitUntil(
            "gmail timeout",
            store
              .cursor("gmail", "a1")
              .pipe(Effect.map((cursor) => cursor?.lastErrorKind === "timeout"))
          )

          const gmailAfterTimeout = yield* store.cursor("gmail", "a1")
          const githubAfterAuth = yield* store.cursor("github", "github")
          const linearAfterNet = yield* store.cursor("linear", "linear")

          linearFailMode = "rate_limit"
          yield* adjustAndWaitUntil(
            "16 seconds",
            "linear rate_limit",
            store
              .cursor("linear", "linear")
              .pipe(Effect.map((cursor) => cursor?.lastErrorKind === "rate_limit"))
          )
          const linearAfterRateLimit = yield* store.cursor("linear", "linear")
          const rateLimitDelayMs =
            linearAfterRateLimit?.nextPollAt === undefined || linearRateLimitAtMs === undefined
              ? 0
              : Date.parse(linearAfterRateLimit.nextPollAt) - linearRateLimitAtMs

          linearFailMode = "ok"
          yield* adjustAndWaitUntil(
            "60 seconds",
            "linear recover",
            store
              .cursor("linear", "linear")
              .pipe(Effect.map((cursor) => cursor?.consecutiveFailures === 0))
          )
          const githubCallsWhilePaused = githubCalls.length
          const linearAfterRecover = yield* store.cursor("linear", "linear")

          githubAuthFailed = false
          mcp.emitConnected("github")
          yield* waitUntil(
            "github reconnect",
            store
              .cursor("github", "github")
              .pipe(Effect.map((cursor) => cursor?.consecutiveFailures === 0))
          )
          const githubAfterReconnect = yield* store.cursor("github", "github")

          return {
            gmailKind: gmailAfterTimeout?.lastErrorKind,
            githubPausedKind: githubAfterAuth?.lastErrorKind,
            githubPausedNextPoll: githubAfterAuth?.nextPollAt,
            githubCallsWhilePaused,
            githubRecoveredFailures: githubAfterReconnect?.consecutiveFailures,
            linearNetFailures: linearAfterNet?.consecutiveFailures,
            linearRateLimitKind: linearAfterRateLimit?.lastErrorKind,
            rateLimitDelayMs,
            linearRecoveredFailures: linearAfterRecover?.consecutiveFailures
          }
        })
      ).pipe(Effect.provide(TestClock.layer()))
    )

    expect(outcome.gmailKind).toBe("timeout")
    expect(outcome.githubPausedKind).toBe("auth")
    expect(outcome.githubPausedNextPoll).toBeUndefined()
    expect(outcome.githubCallsWhilePaused).toBe(1)
    expect(outcome.githubRecoveredFailures).toBe(0)
    expect(outcome.linearNetFailures).toBe(1)
    expect(outcome.linearRateLimitKind).toBe("rate_limit")
    expect(outcome.rateLimitDelayMs).toBeGreaterThanOrEqual(50_000)
    expect(outcome.linearRecoveredFailures).toBe(0)
  })

  it("aborts in-flight remote polls on sleep, coalesces duplicate resumes, runs reenable baseline, and dispatches inserted items immediately", async () => {
    const eventsLog: Array<string> = []
    let shouldHangNextPoll = true
    let abortedOnSleep = false
    let pollCounter = 0

    const adapters = makeStubAdapters({
      github: {
        policy: basePolicy({ baseIntervalMs: 300_000, cycleDeadlineMs: 60_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "github", cursorAccount: "github", label: "GitHub" }]),
        baseline: (_deps, _target, reason: SignalBaselineReason) => {
          eventsLog.push(`baseline:${reason}`)
          return Effect.succeed({
            cursor: `base-${reason}`,
            since: "2026-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: []
          })
        },
        poll: () => {
          pollCounter += 1
          eventsLog.push(`poll:${pollCounter}`)
          if (shouldHangNextPoll) {
            shouldHangNextPoll = false
            return Effect.tryPromise({
              try: (signal) =>
                new Promise<SignalFetchOutcome>((_resolve, reject) => {
                  signal.addEventListener("abort", () => {
                    abortedOnSleep = true
                    reject(new Error("aborted"))
                  })
                }),
              catch: (cause) =>
                new SignalFetchError({
                  source: "github",
                  kind: SIGNAL_ERROR_KIND.network,
                  publicMessage: "Aborted",
                  cause
                })
            })
          }
          return Effect.succeed({
            cursor: `poll-${pollCounter}`,
            since: "2099-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: [
              {
                source: "github",
                account: "github",
                externalId: `notif-${pollCounter}`,
                threadKey: "org/repo#42",
                title: "org/repo: Fix race",
                sender: "org/repo",
                receivedAt: "2099-01-01T00:00:00.000Z",
                snippet: "Pull Request, review requested.",
                detail: { url: "https://github.com/org/repo/pull/42" }
              }
            ]
          })
        }
      }
    })

    const mcp = makeStubMcp()
    const { power, emitSleep } = makePower()

    const outcome = await withTempDatabase(
      Effect.scoped(
        Effect.gen(function* () {
          const switches = yield* SignalSwitchStore
          const catalog = yield* AutomationCatalog
          const triggers = yield* AutomationTriggers
          const store = yield* ConnectionItemStore
          const sql = yield* SqlClient.SqlClient

          yield* catalog.create(
            newAutomation({
              name: "GitHub watcher",
              prompt: "Check PR",
              history: "fresh",
              triggers: [eventTrigger("github.received")],
              idempotency_key: "1a3d1f0e-9b7c-4d2a-8e5f-1c2b3a4d5e03"
            }),
            "owner"
          )
          yield* triggers.publishConnectionItems()

          const control = signalsControlLayer().pipe(
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          const runtime = signalRuntimeLayer({
            power,
            adapters,
            startupDelayMs: 0,
            wakeSettleMs: 15_000,
            wakeStaggerMs: 0,
            random: () => 0.5
          }).pipe(
            Layer.provide(control),
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          yield* Layer.build(Layer.merge(control, runtime))

          yield* waitUntil(
            "github initial baseline",
            store.cursor("github", "github").pipe(Effect.map((c) => c?.cursor === "base-initial"))
          )

          yield* adjustAndWaitUntil(
            "305 seconds",
            "github poll 1",
            Effect.sync(() => pollCounter === 1)
          )

          emitSleep(true)
          yield* waitUntil(
            "aborted on sleep",
            Effect.sync(() => abortedOnSleep)
          )

          emitSleep(false)
          emitSleep(false)
          emitSleep(false)
          yield* Effect.promise(() => sleep(30))
          yield* TestClock.adjust("10 seconds")
          yield* Effect.promise(() => sleep(30))
          const pollsBeforeSettle = pollCounter

          yield* adjustAndWaitUntil(
            "6 seconds",
            "queued after wake",
            sql<{
              readonly count: number
            }>`SELECT COUNT(*) AS count FROM automation_event_queue`.pipe(
              Effect.map((rows) => (rows[0]?.count ?? 0) === 1)
            )
          )
          const pollsAfterSettle = pollCounter
          const recentAfterPoll = yield* store.recent("2000-01-01T00:00:00.000Z", 10)

          yield* switches.setEventEnabled({ eventType: "github.received", enabled: false })
          yield* Effect.promise(() => sleep(30))
          yield* switches.setEventEnabled({ eventType: "github.received", enabled: true })
          yield* waitUntil(
            "baseline reenable",
            Effect.sync(() => eventsLog.includes("baseline:reenable"))
          )

          return {
            abortedOnSleep,
            pollsBeforeSettle,
            pollsAfterSettle,
            storedItems: recentAfterPoll.length,
            eventsLog: [...eventsLog]
          }
        })
      ).pipe(Effect.provide(TestClock.layer()))
    )

    expect(outcome.abortedOnSleep).toBe(true)
    expect(outcome.pollsBeforeSettle).toBe(1)
    expect(outcome.pollsAfterSettle).toBe(2)
    expect(outcome.storedItems).toBe(1)
    expect(outcome.eventsLog).toEqual(["baseline:initial", "poll:1", "poll:2", "baseline:reenable"])
  })

  it("drains >200 items, enforces 503 Retry-After across manual wakes, wakes paused Google targets on reconnect, and awaits bounded Check now", async () => {
    let githubPollCount = 0
    let githubMode: "503" | "ok" = "503"
    let gmailAuthFailed = true
    let gmailCalls = 0
    const googleListeners = new Set<(service: GoogleServiceId) => void>()

    const googleService = partialService<GoogleConnections["Service"]>("GoogleConnections", {
      list: () =>
        Effect.succeed({
          oauthConfigured: true,
          pendingOAuth: [],
          accounts: [
            {
              id: "g-1",
              email: "me@example.com",
              authorizations: [{ service: "gmail", scopes: [], status: "ready" }]
            }
          ]
        }),
      onConnected: (listener) => {
        googleListeners.add(listener)
        return () => googleListeners.delete(listener)
      }
    })

    const mcpService = partialService<McpConnections["Service"]>("McpConnections", {
      snapshot: () => Effect.succeed([]),
      onConnected: () => () => undefined,
      github: {
        state: () =>
          Effect.succeed({
            connection: { kind: "connected", readOnly: true, source: "token" }
          }),
        connect: () => Effect.die("unused"),
        setReadOnly: () => Effect.die("unused"),
        disconnect: () => Effect.die("unused"),
        token: () => Effect.succeed("ghp_test")
      }
    })

    const bulkItems = Array.from({ length: 230 }, (_, index) => ({
      source: "github" as const,
      account: "github",
      externalId: `bulk-${index}`,
      threadKey: `org/repo#${index}`,
      title: `org/repo: Item ${index}`,
      sender: "org/repo",
      receivedAt: "2099-01-01T00:00:00.000Z",
      snippet: "Issue, mention.",
      detail: undefined
    }))

    const adapters = makeStubAdapters({
      gmail: {
        policy: basePolicy({ baseIntervalMs: 60_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "g-1", cursorAccount: "g-1", label: "me@example.com" }]),
        baseline: () => {
          gmailCalls += 1
          if (gmailAuthFailed) {
            return Effect.fail(
              new SignalFetchError({
                source: "gmail",
                kind: SIGNAL_ERROR_KIND.auth,
                publicMessage: "Gmail auth expired"
              })
            )
          }
          return Effect.succeed({
            cursor: "gm-1",
            since: undefined,
            pollAfter: undefined,
            items: []
          })
        }
      },
      github: {
        policy: basePolicy({
          baseIntervalMs: 300_000,
          minBackoffMs: 10_000,
          maxBackoffMs: 300_000
        }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "github", cursorAccount: "github", label: "GitHub" }]),
        baseline: () => {
          githubPollCount += 1
          if (githubMode === "503") {
            return Effect.fail(
              new SignalFetchError({
                source: "github",
                kind: SIGNAL_ERROR_KIND.network,
                publicMessage: "GitHub 503",
                retryAfterMs: 45_000
              })
            )
          }
          return Effect.succeed({
            cursor: "gh-base",
            since: "2026-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: []
          })
        },
        poll: () => {
          githubPollCount += 1
          return Effect.succeed({
            cursor: `gh-poll-${githubPollCount}`,
            since: "2099-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: bulkItems
          })
        }
      }
    })

    const { power } = makePower()

    const outcome = await withTempDatabase(
      Effect.scoped(
        Effect.gen(function* () {
          const catalog = yield* AutomationCatalog
          const triggers = yield* AutomationTriggers
          const store = yield* ConnectionItemStore
          const sql = yield* SqlClient.SqlClient

          yield* catalog.create(
            newAutomation({
              name: "Bulk GitHub watcher",
              prompt: "Check items",
              history: "fresh",
              triggers: [eventTrigger("github.received")],
              idempotency_key: "1a3d1f0e-9b7c-4d2a-8e5f-1c2b3a4d5e99"
            }),
            "owner"
          )
          yield* triggers.publishConnectionItems()

          const control = signalsControlLayer({ manualPollTimeoutMs: 5_000 }).pipe(
            Layer.provide(Layer.succeed(GoogleConnections, googleService)),
            Layer.provide(Layer.succeed(McpConnections, mcpService))
          )
          const runtime = signalRuntimeLayer({
            power,
            adapters,
            startupDelayMs: 0,
            random: () => 0.5
          }).pipe(
            Layer.provide(control),
            Layer.provide(Layer.succeed(GoogleConnections, googleService)),
            Layer.provide(Layer.succeed(McpConnections, mcpService))
          )
          const built = yield* Layer.build(Layer.merge(control, runtime))
          const signals = yield* Effect.service(SignalsService).pipe(Effect.provide(built))

          yield* waitUntil(
            "initial 503 and gmail auth pause",
            Effect.gen(function* () {
              const gh = yield* store.cursor("github", "github")
              const gm = yield* store.cursor("gmail", "g-1")
              return gh?.pollAfter !== undefined && gm?.lastErrorKind === "auth"
            })
          )
          const pollsAfter503 = githubPollCount

          yield* signals.triggerPoll("github")
          const pollsAfterManualDuringCooldown = githubPollCount

          githubMode = "ok"
          yield* adjustAndWaitUntil(
            "50 seconds",
            "github baseline after cooldown",
            store.cursor("github", "github").pipe(Effect.map((c) => c?.cursor === "gh-base"))
          )

          const syncCheckResult = yield* signals.triggerPoll("github")
          const cursorRightAfterTriggerPoll = yield* store.cursor("github", "github")

          const [lastInserted] = yield* sql<{ readonly item_id: string }>`
            SELECT item_id FROM connection_items
            ORDER BY fetched_at DESC, item_id DESC LIMIT 1`
          const [storedCount] = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM connection_items`
          yield* waitUntil(
            "all 230 bulk items drained past 200-item batch cap",
            triggers
              .readSourceCursor({ eventType: "email.received", source: "connection_items" })
              .pipe(
                Effect.map(
                  (raw) =>
                    raw !== undefined &&
                    lastInserted !== undefined &&
                    raw.includes(lastInserted.item_id)
                )
              )
          )

          gmailAuthFailed = false
          const gmailCallsBeforeReconnect = gmailCalls
          for (const listener of googleListeners) listener("gmail")
          yield* waitUntil(
            "gmail recovered after google onConnected",
            store.cursor("gmail", "g-1").pipe(Effect.map((c) => c?.consecutiveFailures === 0))
          )

          return {
            pollsAfter503,
            pollsAfterManualDuringCooldown,
            syncCheckResult,
            cursorRightAfterTriggerPoll: cursorRightAfterTriggerPoll?.cursor,
            storedBulkCount: storedCount?.count ?? 0,
            gmailCallsBeforeReconnect,
            gmailCallsAfterReconnect: gmailCalls
          }
        })
      ).pipe(Effect.provide(TestClock.layer()))
    )

    expect(outcome.pollsAfter503).toBe(1)
    expect(outcome.pollsAfterManualDuringCooldown).toBe(1)
    expect(outcome.syncCheckResult).toEqual({ source: "github", scheduled: true })
    expect(outcome.cursorRightAfterTriggerPoll).toBe("gh-poll-3")
    expect(outcome.storedBulkCount).toBe(230)
    expect(outcome.gmailCallsBeforeReconnect).toBe(1)
    expect(outcome.gmailCallsAfterReconnect).toBe(2)
  })

  it("pauses unavailable signal sources until connection changes instead of looping retries", async () => {
    let calls = 0
    let unavailable = true
    const adapters = makeStubAdapters({
      github: {
        policy: basePolicy({ baseIntervalMs: 30_000, minBackoffMs: 5_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "github", cursorAccount: "github", label: "GitHub" }]),
        baseline: () => {
          calls += 1
          if (unavailable) {
            return Effect.fail(
              new SignalFetchError({
                source: "github",
                kind: SIGNAL_ERROR_KIND.unavailable,
                publicMessage: "GitHub notifications require a classic personal access token."
              })
            )
          }
          return Effect.succeed({
            cursor: "gh-ok",
            since: "2026-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: []
          })
        },
        poll: () =>
          Effect.succeed({
            cursor: "gh-ok",
            since: "2026-01-01T00:00:00.000Z",
            pollAfter: undefined,
            items: []
          })
      }
    })
    const mcp = makeStubMcp()
    const { power } = makePower()

    const outcome = await withTempDatabase(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* ConnectionItemStore
          const control = signalsControlLayer().pipe(
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          const runtime = signalRuntimeLayer({
            power,
            adapters,
            startupDelayMs: 0,
            random: () => 0.5
          }).pipe(
            Layer.provide(control),
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          yield* Layer.build(Layer.merge(control, runtime))

          yield* waitUntil(
            "github unavailable recorded",
            store
              .cursor("github", "github")
              .pipe(Effect.map((cursor) => cursor?.lastErrorKind === "unavailable"))
          )
          const pausedCursor = yield* store.cursor("github", "github")
          yield* TestClock.adjust("5 minutes")
          yield* Effect.yieldNow
          const callsWhilePaused = calls

          unavailable = false
          mcp.emitConnected("github")
          yield* waitUntil(
            "github recovered after reconnect",
            store
              .cursor("github", "github")
              .pipe(Effect.map((cursor) => cursor?.consecutiveFailures === 0))
          )
          return {
            pausedNextPoll: pausedCursor?.nextPollAt,
            callsWhilePaused,
            callsAfterReconnect: calls
          }
        })
      ).pipe(Effect.provide(TestClock.layer()))
    )

    expect(outcome.pausedNextPoll).toBeUndefined()
    expect(outcome.callsWhilePaused).toBe(1)
    expect(outcome.callsAfterReconnect).toBe(2)
  })

  it("recovers persisted unavailable source via reenable baseline on startup even after sleep interruption, while keeping auth and permission paused", async () => {
    const githubBaselineReasons: Array<string> = []
    let githubLists = 0
    let githubPollCalls = 0
    let linearBaselineCalls = 0
    let sentryBaselineCalls = 0
    const { power, emitSleep } = makePower()

    const adapters = makeStubAdapters({
      github: {
        policy: basePolicy({ baseIntervalMs: 30_000, minBackoffMs: 5_000 }),
        available: () => true,
        listTargets: () =>
          Effect.gen(function* () {
            githubLists += 1
            if (githubLists === 1) {
              emitSleep(true)
              yield* Effect.sleep("20 millis")
            }
            return [{ accountKey: "github", cursorAccount: "github", label: "GitHub" }]
          }),
        baseline: (_deps, _target, reason) =>
          Effect.sync(() => {
            githubBaselineReasons.push(reason)
            return {
              cursor: "gh-recovered",
              since: "2026-12-08T12:00:00Z",
              pollAfter: undefined,
              items: []
            }
          }),
        poll: () =>
          Effect.sync(() => {
            githubPollCalls += 1
            return {
              cursor: "gh-recovered",
              since: "2026-12-08T12:00:00Z",
              pollAfter: undefined,
              items: []
            }
          })
      },
      linear: {
        policy: basePolicy({ baseIntervalMs: 30_000, minBackoffMs: 5_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "linear", cursorAccount: "linear", label: "Linear" }]),
        baseline: () =>
          Effect.sync(() => {
            linearBaselineCalls += 1
            return { cursor: "l", since: undefined, pollAfter: undefined, items: [] }
          })
      },
      sentry: {
        policy: basePolicy({ baseIntervalMs: 30_000, minBackoffMs: 5_000 }),
        available: () => true,
        listTargets: () =>
          Effect.succeed([{ accountKey: "sentry", cursorAccount: "sentry", label: "Sentry" }]),
        baseline: () =>
          Effect.sync(() => {
            sentryBaselineCalls += 1
            return { cursor: "s", since: undefined, pollAfter: undefined, items: [] }
          })
      }
    })
    const mcp = makeStubMcp()

    const outcome = await withTempDatabase(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* ConnectionItemStore
          yield* store.saveFetch({
            source: "github",
            account: "github",
            cursor: "old",
            since: "2026-12-01T00:00:00Z",
            pollAfter: undefined,
            nextPollAt: undefined,
            items: []
          })
          yield* store.recordFailure({
            source: "github",
            account: "github",
            error: "GitHub notifications require a classic personal access token.",
            errorKind: SIGNAL_ERROR_KIND.unavailable,
            consecutiveFailures: 1,
            nextPollAt: undefined
          })
          yield* store.recordFailure({
            source: "linear",
            account: "linear",
            error: "Token expired",
            errorKind: SIGNAL_ERROR_KIND.auth,
            consecutiveFailures: 1,
            nextPollAt: undefined
          })
          yield* store.recordFailure({
            source: "sentry",
            account: "sentry",
            error: "Missing scope",
            errorKind: SIGNAL_ERROR_KIND.permission,
            consecutiveFailures: 1,
            nextPollAt: undefined
          })

          const control = signalsControlLayer().pipe(
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          const runtime = signalRuntimeLayer({
            power,
            adapters,
            startupDelayMs: 0,
            wakeSettleMs: 0,
            wakeStaggerMs: 0,
            random: () => 0.5
          }).pipe(
            Layer.provide(control),
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp.service))
          )
          yield* Layer.build(Layer.merge(control, runtime))

          yield* waitUntil(
            "first github target list triggered sleep",
            Effect.sync(() => githubLists === 1)
          )
          yield* TestClock.adjust("50 millis")
          yield* Effect.yieldNow
          emitSleep(false)
          yield* waitUntil(
            "github recovered after resume",
            store
              .cursor("github", "github")
              .pipe(
                Effect.map(
                  (cursor) =>
                    cursor?.lastErrorKind === undefined && cursor?.cursor === "gh-recovered"
                )
              )
          )
          yield* TestClock.adjust("2 minutes")
          yield* Effect.yieldNow
          return {
            githubBaselineReasons,
            githubPollCalls,
            linearBaselineCalls,
            sentryBaselineCalls
          }
        })
      ).pipe(Effect.provide(TestClock.layer()))
    )

    expect(outcome.githubBaselineReasons).toEqual(["reenable"])
    expect(outcome.linearBaselineCalls).toBe(0)
    expect(outcome.sentryBaselineCalls).toBe(0)
  })
})
