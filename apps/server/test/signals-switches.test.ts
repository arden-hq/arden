import { Effect, Fiber, Stream } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationTriggers } from "../src/persistence/automations/triggers.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { SignalSwitchStore } from "../src/persistence/connections/switches.js"
import { eventTrigger, newAutomation } from "./fixtures/automation-input.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

describe("signal event switches and safe re-baseline", () => {
  it("uses protocol defaults when no rows exist and gates publishConnectionItems without replaying disabled items", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const switches = yield* SignalSwitchStore
        const items = yield* ConnectionItemStore
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const sql = yield* SqlClient.SqlClient

        const defaultEmail = yield* switches.isEventEnabled("email.received")
        const defaultImessage = yield* switches.isEventEnabled("imessage.received")
        const defaultImessageActive = yield* switches.isSourceActive("imessage")

        yield* catalog.create(
          newAutomation({
            name: "Watch mail",
            prompt: "Handle mail",
            history: "fresh",
            triggers: [eventTrigger("email.received")],
            idempotency_key: "1a3d1f0e-9b7c-4d2a-8e5f-1c2b3a4d5e01"
          }),
          "owner"
        )

        yield* triggers.publishConnectionItems()

        yield* items.saveFetch({
          source: "gmail",
          account: "acct-1",
          cursor: "h-1",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })

        yield* switches.setEventEnabled({ eventType: "email.received", enabled: false })

        yield* items.saveFetch({
          source: "gmail",
          account: "acct-1",
          cursor: "h-2",
          pollAfter: undefined,
          since: undefined,
          items: [
            {
              source: "gmail",
              account: "acct-1",
              externalId: "m-while-off",
              threadKey: "t-off",
              title: "Arrived while OFF",
              sender: "alice@example.com",
              receivedAt: "2099-01-01T00:00:00.000Z",
              snippet: "Should never trigger",
              detail: undefined
            }
          ]
        })

        const publishedWhileOff = yield* triggers.publishConnectionItems()

        yield* items.recordFailure({
          source: "gmail",
          account: "acct-1",
          error: "Temporary failure",
          errorKind: "network",
          consecutiveFailures: 2,
          nextPollAt: "2099-01-02T00:00:00.000Z"
        })

        yield* switches.setEventEnabled({ eventType: "email.received", enabled: true })

        const cursorAfterReenable = yield* items.cursor("gmail", "acct-1")
        const publishedAfterReenable = yield* triggers.publishConnectionItems()

        yield* items.saveFetch({
          source: "gmail",
          account: "acct-1",
          cursor: "h-3",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })
        const cursorAfterBaseline = yield* items.cursor("gmail", "acct-1")

        yield* items.saveFetch({
          source: "gmail",
          account: "acct-1",
          cursor: "h-4",
          pollAfter: undefined,
          since: undefined,
          items: [
            {
              source: "gmail",
              account: "acct-1",
              externalId: "m-after-on",
              threadKey: "t-on",
              title: "Arrived after ON",
              sender: "bob@example.com",
              receivedAt: "2099-06-01T00:00:00.000Z",
              snippet: "Should trigger",
              detail: undefined
            }
          ]
        })
        const publishedAfterOn = yield* triggers.publishConnectionItems()
        const queuedRows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM automation_event_queue`

        return {
          defaultEmail,
          defaultImessage,
          defaultImessageActive,
          publishedWhileOff,
          needsBaselineAfterReenable: cursorAfterReenable?.needsBaseline,
          failuresAfterReenable: cursorAfterReenable?.consecutiveFailures,
          errorAfterReenable: cursorAfterReenable?.lastError,
          publishedAfterReenable,
          needsBaselineAfterBaseline: cursorAfterBaseline?.needsBaseline,
          publishedAfterOn,
          queuedCount: queuedRows[0]?.count ?? 0
        }
      })
    )

    expect(result).toEqual({
      defaultEmail: true,
      defaultImessage: false,
      defaultImessageActive: false,
      publishedWhileOff: { queued: 0 },
      needsBaselineAfterReenable: true,
      failuresAfterReenable: 0,
      errorAfterReenable: undefined,
      publishedAfterReenable: { queued: 0 },
      needsBaselineAfterBaseline: false,
      publishedAfterOn: { queued: 1 },
      queuedCount: 1
    })
  })

  it("supports per-account overrides and publishes switch change events after commit", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const switches = yield* SignalSwitchStore
        const items = yield* ConnectionItemStore
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers

        yield* catalog.create(
          newAutomation({
            name: "Watch mail accounts",
            prompt: "Handle mail",
            history: "fresh",
            triggers: [eventTrigger("email.received")],
            idempotency_key: "1a3d1f0e-9b7c-4d2a-8e5f-1c2b3a4d5e02"
          }),
          "owner"
        )

        yield* triggers.publishConnectionItems()

        const nextChange = yield* switches.changes.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild
        )
        yield* Effect.yieldNow
        yield* switches.setEventEnabled({
          eventType: "email.received",
          account: "acct-2",
          enabled: false
        })
        const changeBatch = yield* Fiber.join(nextChange)

        const acct1Enabled = yield* switches.isEventEnabled("email.received", "acct-1")
        const acct2Enabled = yield* switches.isEventEnabled("email.received", "acct-2")

        yield* items.saveFetch({
          source: "gmail",
          account: "acct-1",
          cursor: "c1",
          pollAfter: undefined,
          since: undefined,
          items: [
            {
              source: "gmail",
              account: "acct-1",
              externalId: "m-acct-1",
              threadKey: "t-1",
              title: "For acct-1",
              sender: "a@example.com",
              receivedAt: "2099-01-01T00:00:00.000Z",
              snippet: "Hi",
              detail: undefined
            }
          ]
        })
        yield* items.saveFetch({
          source: "gmail",
          account: "acct-2",
          cursor: "c2",
          pollAfter: undefined,
          since: undefined,
          items: [
            {
              source: "gmail",
              account: "acct-2",
              externalId: "m-acct-2",
              threadKey: "t-2",
              title: "For acct-2",
              sender: "b@example.com",
              receivedAt: "2099-01-01T00:00:00.000Z",
              snippet: "Blocked",
              detail: undefined
            }
          ]
        })

        const published = yield* triggers.publishConnectionItems()

        return {
          acct1Enabled,
          acct2Enabled,
          published,
          changes: [...changeBatch]
        }
      })
    )

    expect(result).toEqual({
      acct1Enabled: true,
      acct2Enabled: false,
      published: { queued: 1 },
      changes: [
        {
          eventType: "email.received",
          account: "acct-2",
          enabled: false,
          signalSource: "gmail"
        }
      ]
    })
  })

  it("guards saveFetch against clearing a newer needs_baseline, skips clock switches, preserves explicit ON accounts on global toggle, and escapes LIKE wildcards", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const switches = yield* SignalSwitchStore
        const items = yield* ConnectionItemStore

        yield* items.saveFetch({
          source: "gmail",
          account: "acct_1",
          cursor: "g-1",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })
        yield* items.saveFetch({
          source: "gmail",
          account: "acctX1",
          cursor: "g-2",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })
        yield* items.saveFetch({
          source: "calendar",
          account: "acct_1:primary",
          cursor: "c-1",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })
        yield* items.saveFetch({
          source: "calendar",
          account: "acctX1:primary",
          cursor: "c-2",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })

        yield* switches.setEventEnabled({ eventType: "event_approaching", enabled: false })
        yield* switches.setEventEnabled({ eventType: "event_approaching", enabled: true })
        const calAfterClockToggle = yield* items.cursor("calendar", "acct_1:primary")

        yield* switches.setEventEnabled({
          eventType: "calendar.changed",
          account: "acct_1",
          enabled: false
        })
        yield* switches.setEventEnabled({
          eventType: "calendar.changed",
          account: "acct_1",
          enabled: true
        })
        const calUnderscore = yield* items.cursor("calendar", "acct_1:primary")
        const calWildcardSibling = yield* items.cursor("calendar", "acctX1:primary")

        yield* switches.setEventEnabled({ eventType: "email.received", enabled: false })
        yield* switches.setEventEnabled({
          eventType: "email.received",
          account: "acct_1",
          enabled: true
        })
        yield* items.saveFetch({
          source: "gmail",
          account: "acct_1",
          cursor: "g-1-rebaselined",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          items: []
        })
        yield* switches.setEventEnabled({ eventType: "email.received", enabled: true })
        const explicitOnCursor = yield* items.cursor("gmail", "acct_1")
        const inheritedCursor = yield* items.cursor("gmail", "acctX1")

        const stalePollInsert = yield* items.saveFetch({
          source: "gmail",
          account: "acctX1",
          cursor: "g-2-stale-poll",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: false,
          expectedNeedsBaseline: false,
          expectedWatchedFrom: undefined,
          items: [
            {
              source: "gmail",
              account: "acctX1",
              externalId: "stale-item",
              threadKey: "t-stale",
              title: "Stale pre-toggle poll item",
              sender: "x@example.com",
              receivedAt: "2099-01-01T00:00:00.000Z",
              snippet: "Should not clear needs_baseline",
              detail: undefined
            }
          ]
        })
        const cursorAfterStalePoll = yield* items.cursor("gmail", "acctX1")

        const staleBaselineInsert = yield* items.saveFetch({
          source: "gmail",
          account: "acctX1",
          cursor: "g-2-stale-baseline",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          expectedNeedsBaseline: true,
          expectedWatchedFrom: "1999-01-01T00:00:00.000Z",
          items: []
        })
        const cursorAfterStaleBaseline = yield* items.cursor("gmail", "acctX1")

        yield* items.saveFetch({
          source: "gmail",
          account: "acctX1",
          cursor: "g-2-fresh-baseline",
          pollAfter: undefined,
          since: undefined,
          advanceWatchedFrom: true,
          expectedNeedsBaseline: true,
          expectedWatchedFrom: inheritedCursor?.watchedFrom,
          items: []
        })
        const cursorAfterMatchingBaseline = yield* items.cursor("gmail", "acctX1")

        return {
          calNeedsBaselineAfterClockToggle: calAfterClockToggle?.needsBaseline,
          calUnderscoreNeedsBaseline: calUnderscore?.needsBaseline,
          calWildcardSiblingNeedsBaseline: calWildcardSibling?.needsBaseline,
          explicitOnNeedsBaseline: explicitOnCursor?.needsBaseline,
          inheritedNeedsBaseline: inheritedCursor?.needsBaseline,
          stalePollInsert,
          needsBaselineAfterStalePoll: cursorAfterStalePoll?.needsBaseline,
          staleBaselineInsert,
          needsBaselineAfterStaleBaseline: cursorAfterStaleBaseline?.needsBaseline,
          needsBaselineAfterMatchingBaseline: cursorAfterMatchingBaseline?.needsBaseline
        }
      })
    )

    expect(result).toEqual({
      calNeedsBaselineAfterClockToggle: false,
      calUnderscoreNeedsBaseline: true,
      calWildcardSiblingNeedsBaseline: false,
      explicitOnNeedsBaseline: false,
      inheritedNeedsBaseline: true,
      stalePollInsert: { inserted: 0 },
      needsBaselineAfterStalePoll: true,
      staleBaselineInsert: { inserted: 0 },
      needsBaselineAfterStaleBaseline: true,
      needsBaselineAfterMatchingBaseline: false
    })
  })
})
