import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"

import { connectionItemRef, connectionItemToken } from "../src/persistence/connections/item-ref.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import type { AutomationRun } from "@arden-hq/protocol/automations"
import { automationRunLines } from "../src/tools/automation-tool-text.js"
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
        found: yield* items.availability(ref),
        legacy: yield* items.availability(item.itemId),
        unknown: yield* items.availability("invoice~zzzzzzzzzz")
      }
    })
  )
  expect(outcome.ref).toMatch(/^invoice-due-friday~[0-9a-z]{10}$/u)
  expect(outcome.ref).not.toContain(outcome.itemId)
  expect(outcome.found.kind).toBe("available")
  expect(outcome.legacy.kind).toBe("unknown")
  expect(outcome.unknown.kind).toBe("unknown")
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

it("keeps a name for an item whose preview expired and refuses a name two items share", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const gone = "item_cccccccc-3333-4333-8333-0000000fedcb"
      yield* sql`INSERT INTO connection_item_threads (item_id, source, account, thread_key, item_ref)
        VALUES (${gone}, 'gmail', 'me', 't3', ${connectionItemToken(gone)}),
          ('item_one', 'gmail', 'me', 't1', 'sharedtok1'),
          ('item_two', 'gmail', 'me', 't2', 'sharedtok1')`
      const items = yield* ConnectionItemStore
      return {
        shared: yield* items.availability("mail~sharedtok1"),
        expired: yield* items.availability(connectionItemRef("Mail", gone))
      }
    })
  )
  expect(outcome.shared.kind).toBe("ambiguous")
  expect(outcome.expired).toEqual({
    kind: "expired",
    itemId: "item_cccccccc-3333-4333-8333-0000000fedcb"
  })
})

it("tells the model to open a held-back item by its name", () => {
  const text = automationRunLines({
    run_id: "run-1",
    status: "skipped",
    started_at: AT,
    context_mode: "fresh",
    result: "Held back by the filter.",
    skip: {
      kind: "prefilter",
      event: {
        event_type: "event_approaching",
        title: "Invoice due Friday",
        link: { kind: "connection_item", item_id: "item_aaaaaaaa-1111-4111-8111-000000abcdef" }
      },
      run_with_event: { kind: "not_asked" }
    }
  } as unknown as AutomationRun)
  expect(text).toContain(
    `connection_item_read(item="${connectionItemRef("Invoice due Friday", "item_aaaaaaaa-1111-4111-8111-000000abcdef")}")`
  )
  expect(text).not.toContain("item_aaaaaaaa")
})

it("keeps the token an item's name carries", () => {
  expect(connectionItemToken("item_aaaaaaaa-1111-4111-8111-000000abcdef")).toMatch(
    /^[0-9a-z]{10}$/u
  )
  expect(connectionItemToken("item_one")).toBe(connectionItemToken("item_one"))
})
