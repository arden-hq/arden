import { renderJsonSchemaToTs } from "@arden-hq/loop"
import { isRecord } from "@arden-hq/std/json"
import { Option, Schema } from "effect"
import type { ScriptFields } from "../workflows/runtime/contract.js"

export const CODE_MODE_INLINE_MAX_BYTES = 512 * 1024

export const bodyFields = (
  text: string,
  { declaredJson = false }: { readonly declaredJson?: boolean } = {}
): ScriptFields => {
  const json = parseJsonBody(text, declaredJson)
  return json === undefined ? { text } : { text, json }
}

const JSON_OBJECT_START = "{"
const JSON_ARRAY_START = "["

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const parseJsonBody = (text: string, declaredJson: boolean): Schema.Json | undefined => {
  const trimmed = text.trim()
  if (trimmed === "") return undefined
  if (!declaredJson && trimmed[0] !== JSON_OBJECT_START && trimmed[0] !== JSON_ARRAY_START)
    return undefined
  return Option.getOrUndefined(decodeJson(trimmed))
}

const PAGE_FIELDS = "text?: string; json?: unknown"
const PAGE_CURSOR = "{ offset: number; column: number }"
const MATCH_CURSOR = "{ grep_offset: number }"
const MATCH_FIELDS =
  "matches?: number; rows?: Array<{ line: number; column: number; text: string; match: boolean; truncated: boolean }>"
const READ_FIELDS = `total_lines?: number; has_more?: boolean; truncated?: boolean; next?: ${PAGE_CURSOR} | ${MATCH_CURSOR}; ${PAGE_FIELDS}; ${MATCH_FIELDS}`

export const OUTPUT_SHAPES: Readonly<Record<string, string>> = {
  email_search:
    "{ account_ref: string; messages: Array<{ message_ref: string; thread_ref: string; from: string; to: string; subject: string; received_at: string | null; snippet: string }>; next_page_ref: string | null; incomplete: boolean; failed_message_count: number; failure_reasons: string[] }",
  email_thread_search:
    "{ account_ref: string; threads: Array<{ thread_ref: string; subject: string; message_count: number; latest_from: string; latest_at: string | null; snippet: string }>; next_page_ref: string | null; incomplete: boolean; failed_thread_count: number; failure_reasons: string[] }",
  email_read:
    "{ message_ref: string; thread_ref: string; from: string; to: string; cc: string; subject: string; received_at: string | null; body: string; attachments: string[]; attachment_details: Array<{ index: number; filename: string; mime_type: string; byte_length: number | null; attachment_id: string | null }> }",
  email_thread_read:
    "{ account_ref: string; thread_ref: string; message_count: number; page_start: number; page_message_count: number; messages: Array<{ message_ref: string; from: string; to: string; cc: string; subject: string; received_at: string | null; body_truncated: boolean; attachments: string[]; attachment_details: Array<{ index: number; filename: string; mime_type: string; byte_length: number | null; attachment_id: string | null }> }>; next_page_ref: string | null; has_more: boolean; output_truncated: boolean }",
  calendar_search:
    "{ account_ref: string; calendar_id: string; events: Array<{ event_ref: string; calendar_id: string; title: string; description: string; location: string; start: string; end: string; all_day: boolean; status: string; url: string | null; recurring_event_id: string | null; recurrence: string[]; meet_link: string | null; organizer: string | null; my_response: string | null; attendees: Array<{ email: string; response_status: string | null }> }>; next_page_ref: string | null }",
  drive_search:
    "{ account_ref: string; files: Array<{ file_ref: string; name: string; kind: string; mime_type: string; byte_length: string | null; modified_at: string | null; url: string }>; next_page_ref: string | null; incomplete_search: boolean }",
  file_read: `{ path: string; absolute_path?: string; bytes: number; ${READ_FIELDS}; pdf_pages?: number; media_type?: string; width?: number; height?: number }`,
  web_fetch: `{ requested_url: string; final_url: string; status: number; content_type: string; bytes: number; truncated: boolean; total_lines?: number; has_more?: boolean; next?: ${MATCH_CURSOR}; ${MATCH_FIELDS}; text: string; json?: unknown }`,
  wiki_read_page: `{ page: { path: string; title: string; aliases: string[]; lifecycle: "active" | "redirect" }; offset: number; limit: number; total_lines: number; content_truncated: boolean; chars: number; over_budget: boolean; next?: ${PAGE_CURSOR}; ${PAGE_FIELDS} }`,
  wiki_search:
    '{ query: string; entries: Array<{ path: string; title: string; aliases: string[]; lifecycle: "active" | "redirect"; snippet: string }> }',
  browser_snapshot: `{ text: string; json?: unknown; next?: ${MATCH_CURSOR}; ${MATCH_FIELDS}; snapshot_ref?: string; tab?: { tab_ref: string; url: string; loading?: boolean }; [key: string]: unknown }`,
  browser_act:
    "{ page?: { text: string; json?: unknown; snapshot_ref?: string; tab?: { tab_ref: string; url: string; loading?: boolean }; [key: string]: unknown }; [key: string]: unknown }",
  browser_steps:
    "{ completed_steps?: number; total_steps?: number; stopped_reason?: string; failed_step?: number; failed_error?: string; page?: { text: string; json?: unknown; snapshot_ref?: string; tab?: { tab_ref: string; url: string; loading?: boolean }; [key: string]: unknown }; [key: string]: unknown }",
  session_read:
    "{ messages?: Array<{ seq: number; role: string; text: string }>; has_more_after?: boolean; has_more_before?: boolean; items?: Array<{ cursor: number; tool_name: string; status: string; changes_state: boolean; payload: { text: string; total_chars: number }; continue_args: Record<string, unknown> | null }>; next_args?: Record<string, unknown> | null }",
  session_list:
    "{ items: Array<{ session_ref: string; name: string | null; session_type: string; space: string | null; last_activity: string; message_count: number; run_status: string | null; is_active: boolean }>; count: number; has_more: boolean; next_offset: number | null }",
  exec_command: `{ cwd: string; access: string; state: "exited"; exit_code: number; stdout_bytes: number; stderr_bytes: number; artifact_ref?: string; output_artifact_truncated: boolean } | { cwd: string; access: string; state: "running"; session_id: number } | { ${READ_FIELDS} }`,
  space_board_read:
    "{ space: { space_ref: string; name: string; instructions: string | null; page_path: string | null; inference: unknown }; entries: Array<{ task: Record<string, unknown>; task_url: string; comments: Array<Record<string, unknown>>; attachments: Array<Record<string, unknown>> }>; live_count: number; settled_shown: number }"
}

export const outputShapeOf = (toolName: string, outputSchema?: unknown): string | undefined => {
  const known = OUTPUT_SHAPES[toolName]
  if (known !== undefined) return known
  if (!isRecord(outputSchema)) return undefined
  return renderJsonSchemaToTs(outputSchema)
}

export type ScriptToolDescription = {
  readonly name: string
  readonly call: string
  readonly agent_modes: ReadonlyArray<string>
  readonly signature: string
  readonly description: string
  readonly input_schema: Schema.Json
  readonly output_shape?: string
  readonly returns: string
  readonly changes_state: boolean
}

export type ScriptToolSearchEntry = {
  readonly name: string
  readonly call: string
  readonly signature: string
  readonly summary: string
  readonly changes_state: boolean
  readonly output_shape?: string
}

export type ScriptToolGroupSummary = {
  readonly namespace: string
  readonly count: number
  readonly tools: ReadonlyArray<string>
}

export type ScriptToolListEntry = {
  readonly name: string
  readonly call: string
  readonly signature: string
  readonly summary: string
  readonly changes_state: boolean
}

export const SCRIPT_RETURNS =
  "{ content: string, preview: string, data: object | null }. `content` is written for the model; do not parse it. `data` is the tool's structured result; `text` holds the selected text and `json` the parsed body when available (`fields_truncated: true` means inline script fields exceeded 512 KiB; read `output_ref` with `blob.*` or pass a smaller page). For grep use `rows`. Continue a page with `next` on the original source."
