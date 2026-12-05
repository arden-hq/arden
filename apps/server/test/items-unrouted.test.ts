import { Effect } from "effect"
import { expect, it } from "vitest"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { DayActivity } from "../src/persistence/automations/day-activity.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-11-20T00:00:00.000Z"

it("a fetch stores items with no routing step, and the Daily note lists them without a Space", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const items = yield* ConnectionItemStore
      const day = yield* DayActivity
      const saved = yield* items.saveFetch({
        source: "gmail",
        account: "me",
        cursor: "c1",
        pollAfter: undefined,
        since: undefined,
        items: [
          {
            source: "gmail",
            account: "me",
            externalId: "m1",
            threadKey: "t1",
            title: "Invoice",
            sender: "Ann",
            receivedAt: AT,
            snippet: "Pay it",
            detail: undefined
          }
        ]
      })
      const read = yield* day.read({
        start: "2026-11-19T12:00:00.000Z",
        end: "2026-11-20T12:00:00.000Z"
      })
      return {
        saved,
        items: read.items.map(({ itemId: _itemId, ...item }) => item)
      }
    })
  )
  expect(outcome).toEqual({
    saved: { inserted: 1 },
    items: [
      {
        source: "gmail",
        receivedAt: AT,
        sender: "Ann",
        title: "Invoice",
        snippet: "Pay it",
        sentByOwner: false
      }
    ]
  })
})
