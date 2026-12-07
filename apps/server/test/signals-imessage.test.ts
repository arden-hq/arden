import { SIGNAL_ERROR_KIND } from "@arden-hq/protocol/signals"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { connectionItemEvent } from "../src/automations/producers/connection-item.js"
import { renderEvent } from "../src/persistence/automations/event-text.js"
import {
  SignalFetchError,
  type AppleMessagesReader,
  type SignalAdapterDeps
} from "../src/signals/adapter.js"
import { imessageSignalAdapter } from "../src/signals/adapters/imessage.js"
import { partialService } from "./kit.js"

const makeDeps = (appleMessages: AppleMessagesReader): SignalAdapterDeps => ({
  google: partialService("GoogleConnections", {}),
  mcp: partialService("McpConnections", {}),
  store: partialService("ConnectionItemStore", {}),
  appleMessages,
  fetch: globalThis.fetch
})

describe("Apple Messages signal adapter", () => {
  it("yields no targets when Messages is disabled", async () => {
    const deps = makeDeps({
      isEnabled: () => Effect.succeed(false),
      head: () => Effect.die("unused"),
      since: () => Effect.die("unused")
    })
    const targets = await Effect.runPromise(imessageSignalAdapter.listTargets(deps))
    expect(targets).toEqual([])
  })

  it("baselines via head() with zero items, advances ROWID on poll, redacts OTP codes, and renders imessage.received", async () => {
    const deps = makeDeps({
      isEnabled: () => Effect.succeed(true),
      head: () => Effect.succeed({ head_rowid: 100, more: false, messages: [] }),
      since: (rowid) =>
        Effect.succeed({
          head_rowid: rowid + 2,
          more: false,
          messages: [
            {
              rowid: rowid + 2,
              guid: "p:0/msg-1",
              chat_ref: "iMessage;-;+15551234567",
              chat_name: "Alex Rivera",
              is_group: false,
              sender: "+15551234567",
              sender_name: "Alex Rivera",
              text: "Your verification code is 482913 for sign-in",
              timestamp: "2026-12-07T19:42:11.000Z",
              attachments_count: 0,
              is_reaction: false
            }
          ]
        })
    })

    const targets = await Effect.runPromise(imessageSignalAdapter.listTargets(deps))
    expect(targets).toEqual([{ accountKey: "local", cursorAccount: "local", label: "This Mac" }])
    const target = targets[0]
    if (target === undefined) throw new Error("expected target")

    const baseline = await Effect.runPromise(
      imessageSignalAdapter.baseline(deps, target, "initial")
    )
    expect(baseline).toEqual({
      cursor: "100",
      since: undefined,
      pollAfter: undefined,
      items: []
    })

    const polled = await Effect.runPromise(
      imessageSignalAdapter.poll(deps, target, {
        cursor: baseline.cursor,
        since: undefined,
        pollAfter: undefined,
        watchedFrom: undefined,
        lastFetchedAt: undefined,
        lastError: undefined,
        lastErrorKind: undefined,
        consecutiveFailures: 0,
        nextPollAt: undefined,
        needsBaseline: false
      })
    )
    expect(polled.cursor).toBe("102")
    expect(polled.items).toHaveLength(1)
    const item = polled.items[0]
    if (item === undefined) throw new Error("expected message item")
    expect(item.snippet).not.toContain("482913")
    expect(item.snippet).toContain("[number]")
    expect(item.threadKey).toBe("iMessage;-;+15551234567")

    const hint = imessageSignalAdapter.openHint(
      { ...item, itemId: "item_im_1", fetchedAt: "2026-12-07T19:42:12.000Z" },
      { gmailAddresses: new Map() }
    )
    expect(hint).toBe(
      'Read the conversation with mac_messages_read_chat(chat_ref="iMessage;-;+15551234567").'
    )

    const event = connectionItemEvent({
      itemId: "item_im_1",
      source: item.source,
      threadKey: item.threadKey,
      title: item.title,
      sender: item.sender,
      receivedAt: item.receivedAt,
      snippet: item.snippet,
      detail: item.detail
    })
    expect(event?.eventType).toBe("imessage.received")
    const rendered = renderEvent(
      {
        event_type: "imessage.received",
        event_key: "item_im_1",
        queued_at: "2026-12-07T19:42:12.000Z",
        produced_by: null,
        context: event?.context ?? {}
      },
      Date.parse("2026-12-07T19:43:00.000Z")
    )
    expect(rendered).toContain("An iMessage arrived")
    expect(rendered).toContain("Apple Messages")
  })

  it("propagates full_disk_access_required as a permission error", async () => {
    const deps = makeDeps({
      isEnabled: () => Effect.succeed(true),
      head: () =>
        Effect.fail(
          new SignalFetchError({
            source: "imessage",
            kind: SIGNAL_ERROR_KIND.permission,
            publicMessage: "Full Disk Access is required"
          })
        ),
      since: () => Effect.die("unused")
    })
    const error = await Effect.runPromise(
      imessageSignalAdapter
        .baseline(
          deps,
          { accountKey: "local", cursorAccount: "local", label: "This Mac" },
          "initial"
        )
        .pipe(Effect.flip)
    )
    expect(error.kind).toBe("permission")
  })
})
