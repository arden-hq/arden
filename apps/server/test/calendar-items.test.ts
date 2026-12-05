import type { GoogleAccount } from "@arden-hq/protocol/google"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"

import { connectionItemEvent } from "../src/automations/producers/connection-item.js"
import { fetchCalendar } from "../src/connections/items/calendar.js"
import { connectionItemRef } from "../src/persistence/connections/item-ref.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { renderEvent } from "../src/persistence/automations/event-text.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const account: GoogleAccount = {
  id: "acct-1",
  email: "me@example.com",
  authorizations: [{ service: "calendar", scopes: [], status: "ready" }]
}

const google = (items: ReadonlyArray<unknown>) => ({
  request: () => Effect.succeed({ account, value: { items, nextSyncToken: "token-2" } })
})

const fetch = (items: ReadonlyArray<unknown>, cursor: string | undefined) =>
  Effect.runPromise(
    fetchCalendar({ google: google(items), account, calendarId: "primary", cursor })
  )

const moved = {
  id: "event-1",
  summary: "Planning",
  start: { dateTime: "2999-01-02T10:00:00Z" },
  end: { dateTime: "2999-01-02T11:00:00Z" },
  organizer: { email: "lead@example.com" },
  created: "2026-01-01T00:00:00Z",
  updated: "2026-01-05T00:00:00Z"
}

describe("calendar changes as items", () => {
  it("takes a baseline on the first fetch and stores nothing", async () => {
    const first = await fetch([moved], undefined)
    expect(first.items).toEqual([])
    expect(JSON.parse(first.cursor).sync_token).toBe("token-2")
  })

  it("stores one item per change, suppresses empty diffs, and publishes calendar.changed", async () => {
    const cursor = (await fetch([moved], undefined)).cursor
    expect((await fetch([moved], cursor)).items).toEqual([])
    const updatedMoved = {
      ...moved,
      location: "Room B",
      updated: "2026-01-06T00:00:00Z"
    }
    const { items } = await fetch([updatedMoved], cursor)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      source: "calendar",
      account: "acct-1",
      externalId: "event-1:2026-01-06T00:00:00Z",
      threadKey: "event-1",
      title: "Planning",
      sender: "lead@example.com",
      detail: {
        change: "changed",
        event_id: "event-1",
        start: "2999-01-02T10:00:00Z",
        changed_fields: ["location"]
      }
    })
    const cancelled = await fetch(
      [{ id: "event-1", status: "cancelled", updated: "2026-01-07T00:00:00Z" }],
      cursor
    )
    expect(cancelled.items).toHaveLength(1)
    expect(cancelled.items[0]?.detail).toMatchObject({ change: "cancelled", event_id: "event-1" })
    const events = items.map((item) =>
      connectionItemEvent({
        itemId: "item_1",
        source: item.source,
        threadKey: item.threadKey,
        title: item.title,
        sender: item.sender,
        receivedAt: item.receivedAt,
        snippet: item.snippet,
        detail: item.detail
      })
    )
    expect(events[0]).toMatchObject({
      eventType: "calendar.changed",
      eventKey: "item_1",
      context: { event: { change: "changed", summary: "Planning" } }
    })
  })

  it("does not drop edits made within 2 minutes of creation and carries end, changed fields, and rich metadata into SQLite", async () => {
    const baseline = (await fetch([], undefined)).cursor
    const createdEvent = {
      id: "event-fast",
      summary: "Design Sync",
      description: "Review architecture doc",
      location: "Room A",
      htmlLink: "https://calendar.google.com/event?eid=fast",
      hangoutLink: "https://meet.google.com/abc-defg-hij",
      attachments: [
        {
          fileUrl: "https://docs.google.com/document/d/123",
          title: "Architecture Doc",
          mimeType: "application/vnd.google-apps.document"
        }
      ],
      start: { dateTime: "2999-05-01T10:00:00Z" },
      end: { dateTime: "2999-05-01T11:00:00Z" },
      organizer: { email: "lead@example.com" },
      created: "2026-11-20T10:00:00Z",
      updated: "2026-11-20T10:00:00Z"
    }
    const editedWithinTwoMinutes = {
      ...createdEvent,
      location: "Room B",
      start: { dateTime: "2999-05-01T10:30:00Z" },
      end: { dateTime: "2999-05-01T11:30:00Z" },
      updated: "2026-11-20T10:00:45Z"
    }
    const first = await fetch([createdEvent], baseline)
    expect(first.items).toHaveLength(1)
    expect(first.items[0]).toMatchObject({
      externalId: "event-fast:2026-11-20T10:00:00Z",
      detail: {
        change: "created",
        start: "2999-05-01T10:00:00Z",
        end: "2999-05-01T11:00:00Z",
        description: "Review architecture doc",
        meeting_link: "https://meet.google.com/abc-defg-hij",
        html_link: "https://calendar.google.com/event?eid=fast",
        attachments: [
          {
            title: "Architecture Doc",
            url: "https://docs.google.com/document/d/123",
            mime_type: "application/vnd.google-apps.document"
          }
        ]
      }
    })
    const second = await fetch([editedWithinTwoMinutes], first.cursor)
    expect(second.items).toHaveLength(1)
    expect(second.items[0]).toMatchObject({
      externalId: "event-fast:2026-11-20T10:00:45Z",
      detail: {
        change: "changed",
        start: "2999-05-01T10:30:00Z",
        end: "2999-05-01T11:30:00Z",
        changed_fields: ["start", "end", "location"]
      }
    })
    await withTempDatabase(
      Effect.gen(function* () {
        const store = yield* ConnectionItemStore
        const sql = yield* SqlClient.SqlClient
        const savedFirst = yield* store.saveFetch({
          source: "calendar",
          account: "acct-1",
          cursor: first.cursor,
          pollAfter: undefined,
          since: undefined,
          items: first.items
        })
        const savedSecond = yield* store.saveFetch({
          source: "calendar",
          account: "acct-1",
          cursor: second.cursor,
          pollAfter: undefined,
          since: undefined,
          items: second.items
        })
        expect({ savedFirst: savedFirst.inserted, savedSecond: savedSecond.inserted }).toEqual({
          savedFirst: 1,
          savedSecond: 1
        })
        const stored = yield* sql<{ readonly external_id: string }>`
          SELECT external_id FROM connection_items WHERE thread_key = 'event-fast' ORDER BY external_id`
        expect(stored).toEqual([
          { external_id: "event-fast:2026-11-20T10:00:00Z" },
          { external_id: "event-fast:2026-11-20T10:00:45Z" }
        ])
      })
    )
    const rendered = renderEvent(
      {
        event_type: "calendar.changed",
        event_key: "item-fast-2",
        queued_at: "2026-11-20T10:00:45Z",
        produced_by: null,
        context: { event: second.items[0]?.detail ?? {} }
      },
      Date.parse("2026-11-20T10:01:00Z")
    )
    expect(rendered).toContain("Ends: 2999-05-01T11:30:00Z")
    expect(rendered).toContain("Changed: start, end, location")
    expect(rendered).toContain("Meeting link: https://meet.google.com/abc-defg-hij")
    expect(rendered).toContain("Calendar link: https://calendar.google.com/event?eid=fast")
    expect(rendered).toContain("Description: Review architecture doc")
    expect(rendered).toContain("Architecture Doc (https://docs.google.com/document/d/123)")
    expect(rendered).toContain(
      `connection_item_read(item=${JSON.stringify(connectionItemRef("Design Sync", "item-fast-2"))})`
    )
  })
})
