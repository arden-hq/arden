import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Schema } from "effect"
import { bundleWithin } from "./contract.js"

const ARDEN_BUNDLE_ID = "com.arden.desktop"
const OWN_WINDOW_REFUSAL =
  "This is Arden's own window, which native control never touches. Use Arden's own tools instead; for connections, call capability_propose."
const SENSITIVE_APP_REFUSAL =
  "Native control never interacts with password managers, terminals, automation apps, or macOS security and system settings."
const BLOCKED_HOTKEY_REFUSAL =
  "Native control refuses system lock, log-out, and force-quit shortcuts."
const NOT_ALLOWED_APP_REFUSAL = "This app is outside the allowed apps configured for this run."
const NOT_THAT_APPS_WINDOW =
  "That window is not one of that app's windows. List the app's windows with computer_read again."
const ANOTHER_WINDOW_ANSWER =
  "The driver answered for a different window than the one asked, so Arden dropped its answer. Observe the window again."

const SENSITIVE_APP_BUNDLES: ReadonlyArray<string> = [
  "com.1password",
  "com.agilebits",
  "com.bitwarden",
  "org.keepassxc",
  "com.dashlane",
  "com.lastpass",
  "in.sinew.enpass",
  "ch.protonmail.pass",
  "me.proton.pass",
  "com.nordpass",
  "com.callpod.keeper",
  "com.apple.passwords",
  "com.apple.keychainaccess",
  "com.apple.securityagent",
  "com.apple.localauthentication.uiagent",
  "com.apple.loginwindow",
  "com.apple.systempreferences",
  "com.apple.preferences",
  "com.apple.controlcenter",
  "com.apple.notificationcenterui",
  "com.apple.systemuiserver",
  "com.apple.activitymonitor",
  "com.apple.scripteditor2",
  "com.apple.automator",
  "com.apple.shortcuts",
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "dev.warp.warp",
  "dev.warp.warp-stable",
  "com.mitchellh.ghostty",
  "org.alacritty",
  "net.kovidgoyal.kitty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "org.tabby"
]

const SENSITIVE_APP_NAMES: ReadonlySet<string> = new Set([
  "1password",
  "bitwarden",
  "keepassxc",
  "dashlane",
  "lastpass",
  "enpass",
  "proton pass",
  "nordpass",
  "keeper",
  "passwords",
  "keychain access",
  "securityagent",
  "loginwindow",
  "system settings",
  "system preferences",
  "control center",
  "notification center",
  "activity monitor",
  "script editor",
  "automator",
  "shortcuts",
  "terminal",
  "iterm",
  "iterm2",
  "warp",
  "ghostty",
  "alacritty",
  "kitty",
  "wezterm",
  "hyper",
  "tabby"
])

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  cmd: "meta",
  command: "meta",
  meta: "meta",
  ctrl: "control",
  control: "control",
  opt: "alt",
  option: "alt",
  alt: "alt",
  shift: "shift"
}

const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: "escape",
  return: "enter"
}

const BLOCKED_HOTKEYS: ReadonlySet<string> = new Set([
  "control+meta+q",
  "meta+shift+q",
  "alt+meta+shift+q",
  "alt+meta+escape"
])

export interface AppIdentity {
  readonly bundle: string | undefined
  readonly name: string | undefined
}

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isArray = Schema.is(Schema.Array(Schema.Json))
const pidOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) ? value : undefined
const errResult = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }]
})

const normalizeName = (value: string): string => value.trim().toLowerCase()

const isOwnApp = (
  pid: number | undefined,
  bundleId: string | undefined,
  ownPid: number | undefined
): boolean =>
  (ownPid !== undefined && pid === ownPid) ||
  (bundleId !== undefined && bundleWithin(bundleId, ARDEN_BUNDLE_ID))

const isSensitiveApp = (identity: AppIdentity): boolean => {
  const bundle = identity.bundle
  if (
    bundle !== undefined &&
    SENSITIVE_APP_BUNDLES.some((blocked) => bundleWithin(bundle, blocked))
  )
    return true
  if (identity.name !== undefined && SENSITIVE_APP_NAMES.has(normalizeName(identity.name)))
    return true
  return false
}

const isAllowedApp = (
  identity: AppIdentity,
  allowedApps: ReadonlyArray<string> | undefined
): boolean => {
  if (allowedApps === undefined || allowedApps.length === 0) return true
  return allowedApps.some((entry) => {
    const normalized = normalizeName(entry)
    if (normalized.length === 0) return false
    if (identity.bundle !== undefined && bundleWithin(identity.bundle, normalized)) return true
    if (identity.name !== undefined && normalizeName(identity.name) === normalized) return true
    return false
  })
}

const canonicalShortcut = (key: string, modifiers: ReadonlyArray<string>): string => {
  const normalizedMods = new Set<string>()
  for (const mod of modifiers) {
    const mapped = MODIFIER_ALIASES[mod.trim().toLowerCase()]
    if (mapped !== undefined) normalizedMods.add(mapped)
  }
  const rawKey = key.trim().toLowerCase()
  const mappedKey = KEY_ALIASES[rawKey] ?? rawKey
  return [...[...normalizedMods].sort(), mappedKey].join("+")
}

const blockedHotkeyRefusal = (key: unknown, modifiers: unknown): string | undefined => {
  if (typeof key !== "string" || !Array.isArray(modifiers)) return undefined
  const mods = modifiers.filter((item): item is string => typeof item === "string")
  return BLOCKED_HOTKEYS.has(canonicalShortcut(key, mods)) ? BLOCKED_HOTKEY_REFUSAL : undefined
}

export const appIdentities = (structured: unknown): ReadonlyMap<number, AppIdentity> => {
  const entries = new Map<number, AppIdentity>()
  if (!isObject(structured) || !isArray(structured.apps)) return entries
  for (const app of structured.apps) {
    if (!isObject(app)) continue
    const pid = pidOf(app.pid)
    if (pid === undefined) continue
    const bundle = typeof app.bundle_id === "string" ? app.bundle_id : undefined
    const name = typeof app.name === "string" ? app.name : undefined
    if (bundle !== undefined || name !== undefined) entries.set(pid, { bundle, name })
  }
  return entries
}

export const nativeCallRefusal = (
  args: Readonly<Record<string, Schema.Json>>,
  ownPid: number | undefined,
  identityOfPid: (pid: number) => AppIdentity | string | undefined,
  allowedApps?: ReadonlyArray<string>
): string | undefined => {
  if (Array.isArray(args.urls)) {
    if (args.urls.some((url) => typeof url === "string" && /^\s*arden:/i.test(url)))
      return OWN_WINDOW_REFUSAL
    if (
      args.urls.some(
        (url) => typeof url === "string" && /^\s*x-apple\.systempreferences:/i.test(url)
      )
    )
      return SENSITIVE_APP_REFUSAL
  }
  const hotkeyRefusal = blockedHotkeyRefusal(args.key, args.modifiers)
  if (hotkeyRefusal !== undefined) return hotkeyRefusal
  const pid = pidOf(args.pid)
  const named = typeof args.bundle_id === "string" ? args.bundle_id : undefined
  const lookedUp = pid === undefined ? undefined : identityOfPid(pid)
  const resolved: AppIdentity =
    typeof lookedUp === "string"
      ? { bundle: named ?? lookedUp, name: undefined }
      : { bundle: named ?? lookedUp?.bundle, name: lookedUp?.name }
  if (isOwnApp(pid, resolved.bundle, ownPid)) return OWN_WINDOW_REFUSAL
  if (isSensitiveApp(resolved)) return SENSITIVE_APP_REFUSAL
  if (
    (resolved.bundle !== undefined || resolved.name !== undefined || pid !== undefined) &&
    !isAllowedApp(resolved, allowedApps)
  )
    return NOT_ALLOWED_APP_REFUSAL
  return undefined
}

export const withoutOwnApps = (
  result: CallToolResult,
  ownPid: number | undefined,
  allowedApps?: ReadonlyArray<string>
): CallToolResult => {
  const structured = result.structuredContent
  if (!isObject(structured) || !isArray(structured.apps)) return result
  const apps = structured.apps.filter((app) => {
    if (!isObject(app)) return true
    const pid = pidOf(app.pid)
    const identity: AppIdentity = {
      bundle: typeof app.bundle_id === "string" ? app.bundle_id : undefined,
      name: typeof app.name === "string" ? app.name : undefined
    }
    if (isOwnApp(pid, identity.bundle, ownPid)) return false
    if (isSensitiveApp(identity)) return false
    if (!isAllowedApp(identity, allowedApps)) return false
    return true
  })
  return apps.length === structured.apps.length
    ? result
    : {
        ...result,
        structuredContent: { ...structured, apps },
        content: [{ type: "text", text: `Found ${apps.length} apps` }]
      }
}

export const ownWindowIssue = (input: object, ownPid: number | undefined): string | undefined => {
  const rec = input as Readonly<Record<string, unknown>>
  const target = rec.target
  const pid =
    rec.pid ??
    (typeof target === "object" && target !== null
      ? (target as Record<string, unknown>).pid
      : undefined)
  const args: Record<string, Schema.Json> = {}
  if (typeof pid === "number") args.pid = pid
  if (typeof rec.bundle_id === "string") args.bundle_id = rec.bundle_id
  if (Array.isArray(rec.urls))
    args.urls = rec.urls.filter((url): url is string => typeof url === "string")
  if (rec.action === "key") {
    if (typeof rec.key === "string") args.key = rec.key
    if (Array.isArray(rec.modifiers))
      args.modifiers = rec.modifiers.filter((mod): mod is string => typeof mod === "string")
  }
  return nativeCallRefusal(args, ownPid, () => undefined)
}

const windowIdsOf = (listing: CallToolResult, pid: number): ReadonlySet<number> => {
  const structured = listing.isError ? undefined : listing.structuredContent
  if (!isObject(structured) || !isArray(structured.windows)) return new Set()
  const ids = new Set<number>()
  for (const w of structured.windows) {
    const wid = isObject(w) && pidOf(w.pid) === pid ? pidOf(w.window_id) : undefined
    if (wid !== undefined) ids.add(wid)
  }
  return ids
}

export const windowCall = async (
  name: string,
  args: Readonly<Record<string, Schema.Json>>,
  ownPid: number | undefined,
  send: (name: string, args: Readonly<Record<string, Schema.Json>>) => Promise<CallToolResult>
): Promise<CallToolResult> => {
  const pid = pidOf(args.pid)
  const windowId = pidOf(args.window_id)
  if (pid === undefined || windowId === undefined) return send(name, args)
  if (
    ownPid !== undefined &&
    windowIdsOf(await send("list_windows", { pid: ownPid }), ownPid).has(windowId)
  )
    return errResult(OWN_WINDOW_REFUSAL)
  if (!windowIdsOf(await send("list_windows", { pid }), pid).has(windowId))
    return errResult(NOT_THAT_APPS_WINDOW)
  const result = await send(name, args)
  const s = result.structuredContent
  if (
    isObject(s) &&
    ((s.pid !== undefined && s.pid !== pid) ||
      (s.window_id !== undefined && s.window_id !== windowId))
  )
    return errResult(ANOTHER_WINDOW_ANSWER)
  return result
}
