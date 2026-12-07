import {
  APPLE_APP,
  APPLE_APP_MODE,
  APPLE_APPS_STATUS,
  APPLE_APPS_UNAVAILABLE_REASON,
  type AppleApp,
  type AppleAppMode,
  type AppleAppModes,
  type AppleAppsLiveStatus
} from "@arden-hq/protocol/apple-apps"
import {
  AppleFdaStatusSchema,
  AppleProtectedAppStatusSchema,
  AppleTccStatusSchema
} from "@arden-hq/protocol/effect/apple-apps"
import { PLATFORM } from "@arden-hq/std/process"
import { DateTime, Effect, Option, Schema } from "effect"
import { execFile } from "node:child_process"
import { currentMillis } from "../runtime/clock.js"
import type { McpToolBinding } from "./catalog.js"

export const APPLE_APPS_SERVER_NAME = "apple_apps"
export const APPLE_APPS_SET_MODES_METHOD = "arden/setAppModes"

const DEFAULT_PROBE_TIMEOUT_MS = 5_000
const DEFAULT_PROBE_CACHE_TTL_MS = 5_000

const APPLE_APP_LABELS: Record<AppleApp, string> = {
  calendar: "Calendar",
  reminders: "Reminders",
  contacts: "Contacts",
  notes: "Notes",
  messages: "Messages"
}

const TOOL_PREFIXES: ReadonlyArray<readonly [prefix: string, app: AppleApp]> = [
  ["mac_calendar_", APPLE_APP.calendar],
  ["mac_reminders_", APPLE_APP.reminders],
  ["mac_contacts_", APPLE_APP.contacts],
  ["mac_notes_", APPLE_APP.notes],
  ["mac_messages_", APPLE_APP.messages]
]

export const appleAppForTool = (toolName: string): AppleApp | undefined => {
  for (const [prefix, app] of TOOL_PREFIXES) {
    if (toolName.startsWith(prefix)) return app
  }
  return undefined
}

export const allowsAppleTool = (mode: AppleAppMode, readOnly: boolean): boolean => {
  switch (mode) {
    case APPLE_APP_MODE.off:
      return false
    case APPLE_APP_MODE.read:
      return readOnly
    case APPLE_APP_MODE.act:
      return true
  }
}

export const allowsAppleBinding = (
  binding: Pick<McpToolBinding, "serverName" | "remoteName" | "fullName" | "readOnly">,
  modes: AppleAppModes
): boolean => {
  if (binding.serverName !== APPLE_APPS_SERVER_NAME) return true
  const app = appleAppForTool(binding.remoteName) ?? appleAppForTool(binding.fullName)
  if (app === undefined) return true
  return allowsAppleTool(modes[app], binding.readOnly)
}

export const appleToolDisallowedMessage = (app: AppleApp, mode: AppleAppMode): string => {
  const label = APPLE_APP_LABELS[app]
  const modeLabel = mode === APPLE_APP_MODE.read ? "read-only" : mode
  return `Apple ${label} is set to ${modeLabel} in Settings > Connections.`
}

export const appleAppsLaunchArgs = (modes: AppleAppModes): ReadonlyArray<string> => [
  "mcp",
  "--modes",
  JSON.stringify(modes)
]

const HelperStatusRawSchema = Schema.fromJsonString(
  Schema.Struct({
    calendar: AppleTccStatusSchema,
    reminders: AppleTccStatusSchema,
    contacts: AppleTccStatusSchema,
    full_disk_access: AppleFdaStatusSchema,
    notes: AppleProtectedAppStatusSchema,
    messages: AppleProtectedAppStatusSchema
  })
)

const decodeHelperStatus = Schema.decodeUnknownOption(HelperStatusRawSchema)

export interface AppleAppsStatusProbeOptions {
  readonly helperPath?: string | undefined
  readonly platform?: NodeJS.Platform
  readonly timeoutMs?: number
  readonly cacheTtlMs?: number
}

export type AppleAppsStatusProbe = (options?: {
  readonly refresh?: boolean
}) => Effect.Effect<AppleAppsLiveStatus>

export const probeAppleAppsStatus = Effect.fn("AppleApps.probeStatus")(function* (
  options?: AppleAppsStatusProbeOptions
): Effect.fn.Return<AppleAppsLiveStatus> {
  const platform = options?.platform ?? process.platform
  if (platform !== PLATFORM.darwin) {
    return {
      kind: APPLE_APPS_STATUS.unavailable,
      reason: APPLE_APPS_UNAVAILABLE_REASON.nonMacos
    } satisfies AppleAppsLiveStatus
  }
  const helperPath = options?.helperPath ?? process.env["ARDEN_APPLE_APPS_HELPER"]
  if (helperPath === undefined || helperPath.length === 0) {
    return {
      kind: APPLE_APPS_STATUS.unavailable,
      reason: APPLE_APPS_UNAVAILABLE_REASON.helperMissing
    } satisfies AppleAppsLiveStatus
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const stdout = yield* Effect.tryPromise({
    try: (signal) =>
      new Promise<string>((resolve, reject) => {
        const composed = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        execFile(
          helperPath,
          ["status"],
          { encoding: "utf8", maxBuffer: 256 * 1024, signal: composed },
          (error, out) => {
            if (error !== null) {
              reject(error)
              return
            }
            resolve(out)
          }
        )
      }),
    catch: () => undefined
  }).pipe(Effect.catch(() => Effect.succeed(undefined)))

  if (stdout === undefined) {
    return {
      kind: APPLE_APPS_STATUS.unavailable,
      reason: APPLE_APPS_UNAVAILABLE_REASON.probeFailed
    } satisfies AppleAppsLiveStatus
  }

  const decoded = Option.getOrUndefined(decodeHelperStatus(stdout.trim()))
  if (decoded === undefined) {
    return {
      kind: APPLE_APPS_STATUS.unavailable,
      reason: APPLE_APPS_UNAVAILABLE_REASON.probeFailed
    } satisfies AppleAppsLiveStatus
  }

  const checkedAt = DateTime.formatIso(yield* DateTime.now)
  return {
    kind: APPLE_APPS_STATUS.ready,
    checked_at: checkedAt,
    full_disk_access: decoded.full_disk_access,
    calendar: decoded.calendar,
    reminders: decoded.reminders,
    contacts: decoded.contacts,
    notes: decoded.notes,
    messages: decoded.messages
  } satisfies AppleAppsLiveStatus
})

export const makeAppleAppsStatusProbe = (
  options?: AppleAppsStatusProbeOptions
): AppleAppsStatusProbe => {
  const ttlMs = options?.cacheTtlMs ?? DEFAULT_PROBE_CACHE_TTL_MS
  let cached: { readonly status: AppleAppsLiveStatus; readonly expiresAt: number } | undefined
  return Effect.fn("AppleApps.cachedStatusProbe")(function* (request?: {
    readonly refresh?: boolean
  }) {
    const nowMs = currentMillis()
    if (request?.refresh !== true && cached !== undefined && nowMs < cached.expiresAt) {
      return cached.status
    }
    const status = yield* probeAppleAppsStatus(options)
    cached = { status, expiresAt: currentMillis() + ttlMs }
    return status
  })
}
