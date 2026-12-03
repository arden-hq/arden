import { describe, expect, test } from "vitest"
import { nativeCallRefusal, ownWindowIssue, withoutOwnApps } from "../src/computer/own-windows.js"

describe("computer-use blocklist and allowed_apps", () => {
  test("blocks own app, password managers, terminals, system settings, and automation tools", () => {
    const blockedBundles = [
      "com.arden.desktop",
      "com.1password.1password",
      "com.agilebits.onepassword7",
      "com.bitwarden.desktop",
      "org.keepassxc.keepassxc",
      "com.apple.Passwords",
      "com.apple.keychainaccess",
      "com.apple.systempreferences",
      "com.apple.SecurityAgent",
      "com.apple.Terminal",
      "com.googlecode.iterm2",
      "com.mitchellh.ghostty",
      "com.apple.Automator",
      "com.apple.shortcuts"
    ]
    for (const bundleId of blockedBundles) {
      expect(
        nativeCallRefusal({ bundle_id: bundleId }, 4242, () => undefined),
        bundleId
      ).toBeDefined()
    }
    expect(
      nativeCallRefusal({ pid: 99 }, 4242, () => ({ bundle: undefined, name: "1Password" }))
    ).toBeDefined()
    expect(
      nativeCallRefusal(
        { urls: ["x-apple.systempreferences:com.apple.preference.security"] },
        4242,
        () => undefined
      )
    ).toBeDefined()
    expect(
      nativeCallRefusal({ bundle_id: "com.apple.Notes" }, 4242, () => undefined)
    ).toBeUndefined()
  })

  test("blocks lock, log-out, and force-quit hotkeys regardless of modifier spelling", () => {
    expect(
      ownWindowIssue({ action: "key", key: "q", modifiers: ["cmd", "ctrl"] }, 4242)
    ).toBeDefined()
    expect(
      ownWindowIssue({ action: "key", key: "Q", modifiers: ["shift", "cmd"] }, 4242)
    ).toBeDefined()
    expect(
      ownWindowIssue({ action: "key", key: "esc", modifiers: ["cmd", "alt"] }, 4242)
    ).toBeDefined()
    expect(ownWindowIssue({ action: "key", key: "c", modifiers: ["cmd"] }, 4242)).toBeUndefined()
  })

  test("enforces per-run allowed_apps while keeping sensitive apps unconditionally blocked", () => {
    expect(
      nativeCallRefusal({ bundle_id: "com.apple.Notes" }, 4242, () => undefined, [
        "com.apple.Notes"
      ])
    ).toBeUndefined()
    expect(
      nativeCallRefusal({ pid: 10 }, 4242, () => ({ bundle: "com.apple.Safari", name: "Safari" }), [
        "Notes"
      ])
    ).toBeDefined()
    expect(
      nativeCallRefusal({ bundle_id: "com.1password.1password" }, 4242, () => undefined, [
        "com.1password.1password"
      ])
    ).toBeDefined()
  })

  test("filters sensitive apps and disallowed apps from list_apps results", () => {
    const filtered = withoutOwnApps(
      {
        content: [{ type: "text", text: "Found 4 apps" }],
        structuredContent: {
          apps: [
            { pid: 4242, bundle_id: "com.arden.desktop", name: "Arden" },
            { pid: 100, bundle_id: "com.1password.1password", name: "1Password" },
            { pid: 200, bundle_id: "com.apple.Notes", name: "Notes" },
            { pid: 300, bundle_id: "com.apple.Safari", name: "Safari" }
          ]
        }
      },
      4242,
      ["Notes"]
    )
    expect(filtered.structuredContent).toEqual({
      apps: [{ pid: 200, bundle_id: "com.apple.Notes", name: "Notes" }]
    })
  })
})
