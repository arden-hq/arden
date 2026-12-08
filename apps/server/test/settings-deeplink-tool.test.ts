import { TOOL_DATA, type HistoryToolCall } from "@arden-hq/protocol/chat"
import type { NavigationRequestedEvent } from "@arden-hq/protocol"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { decodeHistoryResultFields } from "../src/chat/transcript-extensions.js"
import { makeSessionActionTools } from "../src/tools/session-actions.js"

const stubServices = (appended: Array<NavigationRequestedEvent>) =>
  ({
    store: {},
    queries: {},
    automations: {},
    spaces: {},
    work: {},
    wiki: {},
    events: {
      appendEvent: (event: NavigationRequestedEvent) =>
        Effect.sync(() => {
          appended.push(event)
          return { sequence: appended.length }
        })
    },
    executions: {
      priorResults: () => Effect.succeed([])
    }
  }) as unknown as Parameters<typeof makeSessionActionTools>[0]

const makeCtx = () =>
  ({
    toolCallId: "tc-settings-1",
    signal: new AbortController().signal,
    run: {
      runId: "run-1",
      sessionId: "sess-1"
    }
  }) as unknown as Parameters<ReturnType<typeof makeSessionActionTools>[number]["execute"]>[1]

const makeCall = (data: Record<string, unknown>): HistoryToolCall =>
  ({
    id: "tc-1",
    name: "app_open",
    kind: "tool",
    arguments: "{}",
    status: { kind: "settled", is_error: false },
    data: { kind: TOOL_DATA.attached, value: data },
    gmail_send: { kind: "none" }
  }) as unknown as HistoryToolCall

describe("settings deeplink tool and transcript projection", () => {
  it("resolves exact settings target without requiring tab and emits canonical href", async () => {
    const appended: Array<NavigationRequestedEvent> = []
    const appOpen = makeSessionActionTools(stubServices(appended)).find(
      (tool) => tool.definition.name === "app_open"
    )
    if (appOpen === undefined) throw new Error("Expected app_open tool")

    const outcome = await appOpen.execute(
      {
        destination: { kind: "settings", target: "gmail-events" },
        label: "Open Gmail events",
        mode: "offer"
      },
      makeCtx()
    )

    expect(appended).toHaveLength(1)
    expect(appended[0]?.destination).toEqual({
      kind: "settings",
      tab: { kind: "target", tab_id: "integrations", target_id: "gmail-events" }
    })
    expect(outcome.data).toEqual({
      navigation: {
        destination: { kind: "settings", tab: "integrations", target: "gmail-events" },
        label: "Open Gmail events"
      }
    })
    expect(outcome.host).toMatchObject({
      mutation_receipt: {
        outcome: "applied",
        href: "arden:settings/integrations/gmail-events",
        title: "Open Gmail events"
      }
    })
  })

  it("normalizes mismatched tab to the target owning tab", async () => {
    const appended: Array<NavigationRequestedEvent> = []
    const appOpen = makeSessionActionTools(stubServices(appended)).find(
      (tool) => tool.definition.name === "app_open"
    )
    if (appOpen === undefined) throw new Error("Expected app_open tool")

    const outcome = await appOpen.execute(
      {
        destination: { kind: "settings", tab: "advanced", target: "appearance-updates" },
        label: "Open Updates"
      },
      makeCtx()
    )

    expect(appended[0]?.destination).toEqual({
      kind: "settings",
      tab: { kind: "target", tab_id: "appearance", target_id: "appearance-updates" }
    })
    expect(outcome.data).toEqual({
      navigation: {
        destination: { kind: "settings", tab: "appearance", target: "appearance-updates" },
        label: "Open Updates"
      }
    })
  })

  it("rejects unknown settings targets at the schema boundary", async () => {
    const appended: Array<NavigationRequestedEvent> = []
    const appOpen = makeSessionActionTools(stubServices(appended)).find(
      (tool) => tool.definition.name === "app_open"
    )
    if (appOpen === undefined) throw new Error("Expected app_open tool")

    const outcome = await appOpen.execute(
      {
        destination: { kind: "settings", target: "does-not-exist" },
        label: "Bad target"
      },
      makeCtx()
    )
    expect(outcome.is_error).toBe(true)
    expect(outcome.data).toEqual({ outcome: "invalid_arguments" })
    expect(appended).toHaveLength(0)
  })

  it("projects settings navigation requests for targets, aliases, and legacy tab rows", () => {
    const withTarget = decodeHistoryResultFields({
      call: makeCall({
        navigation: {
          label: "Open Gmail events",
          destination: { kind: "settings", tab: "integrations", target: "gmail-events" }
        }
      }),
      result: null
    })
    expect(withTarget.navigationRequest).toEqual({
      label: "Open Gmail events",
      destination: { kind: "settings", tab: "integrations", target: "gmail-events" }
    })

    const withAlias = decodeHistoryResultFields({
      call: makeCall({
        navigation: {
          label: "Open Messages watch",
          destination: { kind: "settings", target: "imessage-events" }
        }
      }),
      result: null
    })
    expect(withAlias.navigationRequest).toEqual({
      label: "Open Messages watch",
      destination: { kind: "settings", tab: "integrations", target: "apple-messages-events" }
    })

    const legacyTabOnly = decodeHistoryResultFields({
      call: makeCall({
        navigation: {
          label: "Open Usage",
          destination: { kind: "settings", tab: "usage" }
        }
      }),
      result: null
    })
    expect(legacyTabOnly.navigationRequest).toEqual({
      label: "Open Usage",
      destination: { kind: "settings", tab: "usage" }
    })

    const vaultTab = decodeHistoryResultFields({
      call: makeCall({
        navigation: {
          label: "Open Vault",
          destination: { kind: "settings", tab: "vault" }
        }
      }),
      result: null
    })
    expect(vaultTab.navigationRequest).toEqual({
      label: "Open Vault",
      destination: { kind: "settings", tab: "vault" }
    })
  })
})
