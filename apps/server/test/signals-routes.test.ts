import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { availableAutomationEvents } from "../src/automations/event-producers.js"
import { GoogleConnections } from "../src/google/service.js"
import { McpConnections } from "../src/mcp/service.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { SignalSwitchStore } from "../src/persistence/connections/switches.js"
import { signalsControlLayer, SignalsService } from "../src/signals/control.js"
import { partialService } from "./kit.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

describe("SignalsService overview, toggle, manual poll, and event catalog gating", () => {
  it("reports overview health, toggles switches, filters event catalog, and schedules manual polls only for connected active sources", async () => {
    const google = partialService<GoogleConnections["Service"]>("GoogleConnections", {
      list: () =>
        Effect.succeed({
          oauthConfigured: true,
          pendingOAuth: [],
          accounts: [
            {
              id: "acct-1",
              email: "me@example.com",
              authorizations: [{ service: "gmail", scopes: [], status: "ready" }]
            }
          ]
        })
    })
    const mcp = partialService<McpConnections["Service"]>("McpConnections", {
      snapshot: () => Effect.succeed([]),
      github: {
        state: () => Effect.succeed({ connection: { kind: "disconnected" } }),
        connect: () => Effect.die("unused"),
        setReadOnly: () => Effect.die("unused"),
        disconnect: () => Effect.die("unused"),
        token: () => Effect.succeed(undefined)
      }
    })

    const outcome = await withTempDatabase(
      Effect.gen(function* () {
        const switches = yield* SignalSwitchStore
        const signals = yield* SignalsService

        const before = yield* signals.overview()
        const catalogBefore = yield* availableAutomationEvents(google, mcp, { signals, switches })
        const gmailPollWhileOn = yield* signals.triggerPoll("gmail")
        const githubPollDisconnected = yield* signals.triggerPoll("github")

        const toggledOff = yield* signals.setEventEnabled({
          eventType: "email.received",
          enabled: false
        })
        const catalogWhileOff = yield* availableAutomationEvents(google, mcp, { signals, switches })
        const gmailPollWhileOff = yield* signals.triggerPoll("gmail")

        const toggledOn = yield* signals.setEventEnabled({
          eventType: "email.received",
          enabled: true
        })
        const catalogAfterOn = yield* availableAutomationEvents(google, mcp, { signals, switches })

        return {
          beforeSources: before.sources.map((s) => ({
            source: s.source,
            connected: s.connected,
            active: s.active,
            status: s.status
          })),
          hasEmailBefore: catalogBefore.some((e) => e.event_type === "email.received"),
          hasImessageBefore: catalogBefore.some((e) => e.event_type === "imessage.received"),
          gmailPollWhileOn,
          githubPollDisconnected,
          toggledOffStatus: toggledOff.source.status,
          toggledOffEnabled: toggledOff.event.enabled,
          hasEmailWhileOff: catalogWhileOff.some((e) => e.event_type === "email.received"),
          gmailPollWhileOff,
          toggledOnEnabled: toggledOn.event.enabled,
          hasEmailAfterOn: catalogAfterOn.some((e) => e.event_type === "email.received")
        }
      }).pipe(
        Effect.provide(
          signalsControlLayer({
            appleMessages: {
              isEnabled: () => Effect.succeed(false),
              head: () => Effect.die("unused"),
              since: () => Effect.die("unused")
            }
          })
        ),
        Effect.provide(Layer.succeed(GoogleConnections, google)),
        Effect.provide(Layer.succeed(McpConnections, mcp))
      )
    )

    expect(outcome).toEqual({
      beforeSources: [
        { source: "gmail", connected: true, active: true, status: "idle" },
        { source: "calendar", connected: false, active: true, status: "disconnected" },
        { source: "github", connected: false, active: true, status: "disconnected" },
        { source: "gitlab", connected: false, active: true, status: "disconnected" },
        { source: "linear", connected: false, active: true, status: "disconnected" },
        { source: "sentry", connected: false, active: true, status: "disconnected" },
        { source: "vercel", connected: false, active: true, status: "disconnected" },
        { source: "stripe", connected: false, active: true, status: "disconnected" },
        { source: "imessage", connected: false, active: false, status: "disconnected" }
      ],
      hasEmailBefore: true,
      hasImessageBefore: false,
      gmailPollWhileOn: { source: "gmail", scheduled: true },
      githubPollDisconnected: { source: "github", scheduled: false },
      toggledOffStatus: "paused",
      toggledOffEnabled: false,
      hasEmailWhileOff: false,
      gmailPollWhileOff: { source: "gmail", scheduled: false },
      toggledOnEnabled: true,
      hasEmailAfterOn: true
    })
  })

  it("filters out cursors for removed Google accounts so stale errors never poison healthy accounts", async () => {
    const google = partialService<GoogleConnections["Service"]>("GoogleConnections", {
      list: () =>
        Effect.succeed({
          oauthConfigured: true,
          pendingOAuth: [],
          accounts: [
            {
              id: "acct-healthy",
              email: "healthy@example.com",
              authorizations: [
                { service: "gmail", scopes: [], status: "ready" },
                { service: "calendar", scopes: [], status: "ready" }
              ]
            }
          ]
        })
    })
    const mcp = partialService<McpConnections["Service"]>("McpConnections", {
      snapshot: () => Effect.succeed([]),
      github: {
        state: () => Effect.succeed({ connection: { kind: "disconnected" } }),
        connect: () => Effect.die("unused"),
        setReadOnly: () => Effect.die("unused"),
        disconnect: () => Effect.die("unused"),
        token: () => Effect.succeed(undefined)
      }
    })

    const overview = await withTempDatabase(
      Effect.gen(function* () {
        const items = yield* ConnectionItemStore
        const signals = yield* SignalsService

        yield* items.saveFetch({
          source: "gmail",
          account: "acct-healthy",
          cursor: "h-1",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })
        yield* items.recordFailure({
          source: "gmail",
          account: "acct-removed",
          error: "Removed account expired",
          errorKind: "auth",
          consecutiveFailures: 3,
          nextPollAt: undefined
        })
        yield* items.saveFetch({
          source: "calendar",
          account: "acct-healthy:primary",
          cursor: "c-1",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })
        yield* items.recordFailure({
          source: "calendar",
          account: "acct-removed:primary",
          error: "Removed calendar expired",
          errorKind: "auth",
          consecutiveFailures: 2,
          nextPollAt: undefined
        })

        return yield* signals.overview()
      }).pipe(
        Effect.provide(
          signalsControlLayer({
            appleMessages: {
              isEnabled: () => Effect.succeed(false),
              head: () => Effect.die("unused"),
              since: () => Effect.die("unused")
            }
          })
        ),
        Effect.provide(Layer.succeed(GoogleConnections, google)),
        Effect.provide(Layer.succeed(McpConnections, mcp))
      )
    )

    const gmail = overview.sources.find((s) => s.source === "gmail")
    const calendar = overview.sources.find((s) => s.source === "calendar")
    expect(gmail?.status).toBe("healthy")
    expect(gmail?.targets.map((t) => t.account)).toEqual(["acct-healthy"])
    expect(calendar?.status).toBe("healthy")
    expect(calendar?.targets.map((t) => t.account)).toEqual(["acct-healthy:primary"])
  })
})
