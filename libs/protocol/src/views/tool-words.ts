import { isRecord } from "@arden-hq/std/json"
import { parseJsonTextOrUndefined } from "../common/json-text.js"
import { TOOL_PRESENTATION, type ToolPresentation } from "../chat/tool-face.js"
import { INTERNAL_TOOLS, VIEWED_TOOL, type ViewedTool } from "./tool-registry.js"

export const STEP_ICON = {
  search: "search",
  globe: "globe",
  file: "file",
  edit: "edit",
  filePlus: "file-plus",
  folder: "folder",
  terminal: "terminal",
  brain: "brain",
  book: "book",
  list: "list",
  mail: "mail",
  slack: "slack",
  calendar: "calendar",
  clock: "clock",
  bell: "bell",
  image: "image",
  wrench: "wrench",
  history: "history",
  table: "table",
  app: "app",
  browser: "browser",
  dot: "dot"
} as const

export type StepIconKey = (typeof STEP_ICON)[keyof typeof STEP_ICON]

export const SAVED_DRAFT_WORDS = "email_draft"
export const RUN_ACTION_TOOL = "run_action"

export const actionToolCallId = (parent: string, name: string): string => `${parent}:action:${name}`

export interface ActionCallView {
  readonly tool_call_id: string
  readonly name: string
  readonly display_name: string
}

export const actionCallView = (
  name: string,
  id: string,
  value: unknown
): ActionCallView | undefined => {
  if (name !== RUN_ACTION_TOOL || !isRecord(value)) return undefined
  const action = value["action_call"]
  if (!isRecord(action)) return undefined
  const { tool_call_id, name: canonical, display_name } = action
  if (
    typeof canonical !== "string" ||
    typeof display_name !== "string" ||
    tool_call_id !== actionToolCallId(id, canonical)
  )
    return undefined
  return { tool_call_id, name: canonical, display_name }
}

type PastVerb =
  | "Added"
  | "Archived"
  | "Changed"
  | "Checked"
  | "Closed"
  | "Commented"
  | "Completed"
  | "Connected"
  | "Created"
  | "Deleted"
  | "Downloaded"
  | "Edited"
  | "Exported"
  | "Fetched"
  | "Finished"
  | "Followed"
  | "Forwarded"
  | "Found"
  | "Imported"
  | "Installed"
  | "Listed"
  | "Loaded"
  | "Looked"
  | "Marked"
  | "Messaged"
  | "Moved"
  | "Notified"
  | "Opened"
  | "Posted"
  | "Proposed"
  | "Published"
  | "Ran"
  | "Read"
  | "Recorded"
  | "Removed"
  | "Renamed"
  | "Replied"
  | "Reported"
  | "Restored"
  | "Retried"
  | "Returned"
  | "Reviewed"
  | "Saved"
  | "Scheduled"
  | "Searched"
  | "Sent"
  | "Set"
  | "Showed"
  | "Started"
  | "Stopped"
  | "Took"
  | "Undid"
  | "Updated"
  | "Uploaded"
  | "Used"
  | "Waited"
  | "Worked"
  | "Wrote"

export type VerbPhrase = PastVerb | `${PastVerb} ${string}`

export interface ToolNaming {
  readonly name: string
  readonly displayName: string | null
}

const ASK_CALLS: ReadonlySet<string> = new Set<ViewedTool>([
  VIEWED_TOOL.ask_user,
  VIEWED_TOOL.permission_offer
])

export function isAskCall(kind: string | undefined): boolean {
  return kind !== undefined && ASK_CALLS.has(kind.toLowerCase())
}

export function isPublicActivityTool(
  name: string,
  presentation: ToolPresentation | undefined
): boolean {
  return presentation !== TOOL_PRESENTATION.status && !INTERNAL_TOOLS.has(name.toLowerCase())
}

function humanize(s: string | null): string | null {
  if (!s) return null
  const spaced = s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ")
    .trim()
  if (!spaced) return null
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function namedTool(tool: ToolNaming): string {
  return humanize(tool.displayName) ?? humanize(tool.name) ?? "a tool"
}

export function parseCallArgs(args: string | undefined): Record<string, unknown> | null {
  if (!args) return null
  const parsed = parseJsonTextOrUndefined(args)
  return isRecord(parsed) ? parsed : null
}
