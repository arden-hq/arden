import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Schema } from "effect"
import { bundleWithin } from "./contract.js"

const ARDEN_BUNDLE_ID = "com.arden.desktop"
const OWN_WINDOW_REFUSAL =
  "This is Arden's own window, which native control never touches. Use Arden's own tools instead; for connections, call capability_propose."
const NOT_THAT_APPS_WINDOW =
  "That window is not one of that app's windows. List the app's windows with computer_read again."
const ANOTHER_WINDOW_ANSWER =
  "The driver answered for a different window than the one asked, so Arden dropped its answer. Observe the window again."

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isArray = Schema.is(Schema.Array(Schema.Json))
const pidOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) ? value : undefined
const errResult = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }]
})

const isOwnApp = (
  pid: number | undefined,
  bundleId: string | undefined,
  ownPid: number | undefined
): boolean =>
  (ownPid !== undefined && pid === ownPid) ||
  (bundleId !== undefined && bundleWithin(bundleId, ARDEN_BUNDLE_ID))

export const appBundles = (structured: unknown): ReadonlyMap<number, string> => {
  const bundles = new Map<number, string>()
  if (!isObject(structured) || !isArray(structured.apps)) return bundles
  for (const app of structured.apps) {
    if (!isObject(app)) continue
    const pid = pidOf(app.pid)
    if (pid !== undefined && typeof app.bundle_id === "string") bundles.set(pid, app.bundle_id)
  }
  return bundles
}

export const nativeCallRefusal = (
  args: Readonly<Record<string, Schema.Json>>,
  ownPid: number | undefined,
  bundleOfPid: (pid: number) => string | undefined
): string | undefined => {
  if (
    Array.isArray(args.urls) &&
    args.urls.some((url) => typeof url === "string" && /^\s*arden:/i.test(url))
  )
    return OWN_WINDOW_REFUSAL
  const pid = pidOf(args.pid)
  const named = typeof args.bundle_id === "string" ? args.bundle_id : undefined
  const bundleId = named ?? (pid === undefined ? undefined : bundleOfPid(pid))
  return isOwnApp(pid, bundleId, ownPid) ? OWN_WINDOW_REFUSAL : undefined
}

export const withoutOwnApps = (
  result: CallToolResult,
  ownPid: number | undefined
): CallToolResult => {
  const structured = result.structuredContent
  if (!isObject(structured) || !isArray(structured.apps)) return result
  const apps = structured.apps.filter(
    (app) =>
      !isObject(app) ||
      !isOwnApp(
        pidOf(app.pid),
        typeof app.bundle_id === "string" ? app.bundle_id : undefined,
        ownPid
      )
  )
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
