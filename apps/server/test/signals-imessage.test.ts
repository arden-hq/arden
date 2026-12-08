import { APPLE_APP_MODE, DEFAULT_APPLE_APP_MODES } from "@arden-hq/protocol/apple-apps"
import { SIGNAL_ERROR_KIND } from "@arden-hq/protocol/signals"
import { Effect } from "effect"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { connectionItemEvent } from "../src/automations/producers/connection-item.js"
import { renderEvent } from "../src/persistence/automations/event-text.js"
import {
  SignalFetchError,
  type AppleMessagesReader,
  type SignalAdapterDeps
} from "../src/signals/adapter.js"
import {
  imessageSignalAdapter,
  makeArdenAppleMessagesReader
} from "../src/signals/adapters/imessage.js"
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

  it("skips rows missing chat_ref or timestamp while advancing head_rowid and passes --modes to arden-apple", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-imessage-modes-"))
    const scriptPath = join(directory, "fake-arden-apple.mjs")
    const argvPath = join(directory, "argv.jsonl")
    const script = `#!/usr/bin/env node
import { appendFileSync } from "node:fs"
appendFileSync(${JSON.stringify(argvPath)}, JSON.stringify(process.argv.slice(2)) + "\\n")
if (process.argv.includes("--head")) {
  process.stdout.write(JSON.stringify({ head_rowid: 50, more: false, messages: [] }))
} else {
  process.stdout.write(JSON.stringify({
    head_rowid: 53,
    more: false,
    messages: [
      { rowid: 51, is_group: false, text: "Missing chat_ref", timestamp: "2026-12-07T19:42:11.000Z", attachments_count: 0, is_reaction: false },
      { rowid: 52, chat_ref: "iMessage;-;+15550001111", is_group: false, text: "Missing timestamp", attachments_count: 0, is_reaction: false },
      { rowid: 53, chat_ref: "iMessage;-;+15551234567", is_group: false, sender: "+15551234567", text: "Valid row", timestamp: "2026-12-07T19:42:12.000Z", attachments_count: 0, is_reaction: false }
    ]
  }))
}
`
    await writeFile(scriptPath, script, "utf8")
    await chmod(scriptPath, 0o755)

    try {
      const modes = { ...DEFAULT_APPLE_APP_MODES, messages: APPLE_APP_MODE.read }
      const reader = makeArdenAppleMessagesReader({
        helperPath: scriptPath,
        platform: "darwin",
        readModes: () => Effect.succeed(modes)
      })
      const deps = makeDeps(reader)
      const target = { accountKey: "local", cursorAccount: "local", label: "This Mac" }

      const base = await Effect.runPromise(imessageSignalAdapter.baseline(deps, target, "initial"))
      expect(base.cursor).toBe("50")

      const polled = await Effect.runPromise(
        imessageSignalAdapter.poll(deps, target, {
          cursor: base.cursor,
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
      expect(polled.cursor).toBe("53")
      expect(polled.items).toHaveLength(1)
      expect(polled.items[0]?.externalId).toBe("53")

      const calls = (await readFile(argvPath, "utf8"))
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line))
      expect(calls).toEqual([
        ["messages", "since", "--head", "--modes", JSON.stringify(modes)],
        ["messages", "since", "--rowid", "50", "--limit", "50", "--modes", JSON.stringify(modes)]
      ])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
