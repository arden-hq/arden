import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { TranscriptDestinationRefSchema } from "../src/chat/transcript-row.js"
import { AppDestinationSchema } from "../src/common/schema.js"
import {
  APP_SETTINGS_TAB,
  APP_SETTINGS_TARGET,
  APP_SETTINGS_TARGETS,
  appDestinationHref,
  defaultDestinationLabel,
  linkBareArdenRefs,
  parseAppDestinationHref,
  resolveSettingsTab,
  resolveSettingsTarget,
  scanBareArdenRefs
} from "../src/destinations/index.js"

const decodeAppDestination = Schema.decodeUnknownSync(AppDestinationSchema)
const decodeTranscriptDestination = Schema.decodeUnknownSync(TranscriptDestinationRefSchema)

describe("settings deeplink destinations", () => {
  it("parses and round-trips general, tab, and exact target hrefs", () => {
    expect(parseAppDestinationHref("arden:settings")).toEqual({ kind: "settings", tab: null })
    expect(appDestinationHref({ kind: "settings", tab: null })).toBe("arden:settings")

    for (const tab of Object.values(APP_SETTINGS_TAB)) {
      const href = `arden:settings/${tab}`
      const parsed = parseAppDestinationHref(href)
      expect(parsed).toEqual({ kind: "settings", tab })
      if (parsed === null) throw new Error(`Expected parsed settings tab for ${href}`)
      expect(appDestinationHref(parsed)).toBe(href)
    }

    for (const target of Object.values(APP_SETTINGS_TARGET)) {
      const meta = APP_SETTINGS_TARGETS[target]
      const canonicalHref = `arden:settings/${meta.tab}/${meta.id}`
      const parsed = parseAppDestinationHref(canonicalHref)
      expect(parsed).toEqual({ kind: "settings", tab: meta.tab, target: meta.id })
      if (parsed === null) throw new Error(`Expected parsed settings target for ${canonicalHref}`)
      expect(appDestinationHref(parsed)).toBe(canonicalHref)

      const shorthand = parseAppDestinationHref(`arden:settings/${meta.id}`)
      expect(shorthand).toEqual({ kind: "settings", tab: meta.tab, target: meta.id })
    }
  })

  it("normalizes tab aliases, target aliases, and moved-tab links to canonical owners", () => {
    expect(resolveSettingsTab("connections")).toBe("integrations")
    expect(resolveSettingsTab("general")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/connections")).toEqual({
      kind: "settings",
      tab: "integrations"
    })
    expect(parseAppDestinationHref("arden:settings/imessage-events")).toEqual({
      kind: "settings",
      tab: "integrations",
      target: "apple-messages-events"
    })
    expect(parseAppDestinationHref("arden:settings/subagents")).toEqual({
      kind: "settings",
      tab: "advanced",
      target: "advanced-subagents"
    })
    expect(parseAppDestinationHref("arden:settings/connections/email-events")).toEqual({
      kind: "settings",
      tab: "integrations",
      target: "gmail-events"
    })
    expect(parseAppDestinationHref("arden:settings/advanced/appearance-updates")).toEqual({
      kind: "settings",
      tab: "appearance",
      target: "appearance-updates"
    })
    expect(
      appDestinationHref({ kind: "settings", tab: "advanced", target: "apple-messages-events" })
    ).toBe("arden:settings/integrations/apple-messages-events")
  })

  it("rejects unknown tabs, unknown targets, extra segments, and malformed hrefs", () => {
    expect(resolveSettingsTarget("nonexistent")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/unknown")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/integrations/")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/integrations/unknown")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/unknown/gmail")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/integrations/gmail/extra")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/integrations/%ZZ")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/%20gmail%20")).toBeNull()
    expect(parseAppDestinationHref("arden:settings/general")).toBeNull()
  })

  it("formats readable default labels for tabs and exact targets", () => {
    expect(defaultDestinationLabel({ kind: "settings", tab: null })).toBe("Settings")
    expect(defaultDestinationLabel({ kind: "settings", tab: "integrations" })).toBe(
      "Connections settings"
    )
    expect(defaultDestinationLabel({ kind: "settings", tab: "vault" })).toBe("Vault settings")
    expect(
      defaultDestinationLabel({ kind: "settings", tab: "integrations", target: "gmail-events" })
    ).toBe("Gmail events")
    expect(
      defaultDestinationLabel({
        kind: "settings",
        tab: "integrations",
        target: "apple-messages-events"
      })
    ).toBe("Watch for new messages")
  })

  it("scans and links bare settings deeplinks in markdown", () => {
    const input =
      "Disable it in arden:settings/integrations/gmail-events or arden:settings/imessage-events."
    const matches = scanBareArdenRefs(input)
    expect(matches.map((m) => m.destination)).toEqual([
      { kind: "settings", tab: "integrations", target: "gmail-events" },
      { kind: "settings", tab: "integrations", target: "apple-messages-events" }
    ])
    expect(linkBareArdenRefs(input, () => undefined)).toBe(
      "Disable it in [Gmail events](arden:settings/integrations/gmail-events) or [Watch for new messages](arden:settings/imessage-events)."
    )
  })

  it("decodes legacy and target settings destinations in protocol schemas", () => {
    expect(decodeAppDestination({ kind: "settings", tab: { kind: "general" } })).toEqual({
      kind: "settings",
      tab: { kind: "general" }
    })
    expect(
      decodeAppDestination({ kind: "settings", tab: { kind: "tab", tab_id: "vault" } })
    ).toEqual({
      kind: "settings",
      tab: { kind: "tab", tab_id: "vault" }
    })
    expect(
      decodeAppDestination({
        kind: "settings",
        tab: { kind: "target", tab_id: "integrations", target_id: "gmail-events" }
      })
    ).toEqual({
      kind: "settings",
      tab: { kind: "target", tab_id: "integrations", target_id: "gmail-events" }
    })

    expect(decodeTranscriptDestination({ kind: "settings", tab: "usage" })).toEqual({
      kind: "settings",
      tab: "usage"
    })
    expect(
      decodeTranscriptDestination({
        kind: "settings",
        tab: "integrations",
        target: "apple-messages-events"
      })
    ).toEqual({
      kind: "settings",
      tab: "integrations",
      target: "apple-messages-events"
    })
  })
})
