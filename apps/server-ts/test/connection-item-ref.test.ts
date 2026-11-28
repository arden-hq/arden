import { Effect } from "effect"
import { expect, it } from "vitest"

import { connectionItemRef } from "../src/persistence/connections/item-ref.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { renderItemsState } from "../src/tools/connection-items.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-11-20T00:00:00.000Z"

it("names a stored item by its title and finds it again from that name", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const items = yield* ConnectionItemStore
      yield* items.saveFetch({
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
            title: "Invoice due Friday",
            sender: "Ann",
            receivedAt: AT,
            snippet: "Pay it",
            detail: undefined
          }
        ]
      })
      const [item] = yield* items.recent("2000-01-01T00:00:00.000Z", 10)
      if (item === undefined) throw new Error("no item stored")
      const ref = connectionItemRef(item.title, item.itemId)
      return {
        ref,
        itemId: item.itemId,
        resolved: yield* items.resolve(ref),
        legacy: yield* items.resolve(item.itemId),
        unknown: yield* items.resolve("invoice~zzzzzz")
      }
    })
  )
  expect(outcome.ref).toMatch(/^invoice-due-friday~[0-9a-z]{6}$/u)
  expect(outcome.ref).not.toContain(outcome.itemId)
  expect(outcome.resolved).toBe(outcome.itemId)
  expect(outcome.legacy).toBe(outcome.itemId)
  expect(outcome.unknown).toBe("invoice~zzzzzz")
})

it("lists items by name in connection_items_state text", () => {
  const text = renderItemsState(
    {
      since: AT,
      sources: [],
      offers: { offered: 0, started: 0, skipped: 0 }
    },
    [
      {
        item_ref: "invoice-due-friday~a1b2c3",
        source: "gmail",
        from: "Ann",
        title: "Invoice due Friday",
        received: AT
      }
    ]
  )
  expect(text).toContain("Item invoice-due-friday~a1b2c3")
  expect(text).toContain("connection_item_read(item=...)")
  expect(text).not.toMatch(/item_id|item_[0-9a-f]{8}/u)
})
