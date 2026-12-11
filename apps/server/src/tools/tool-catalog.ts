import type { ToolEntry, ToolInputSource } from "@arden-hq/loop"
import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { Predicate } from "effect"

import type { SpecialChat } from "../context/special-chat.js"
import { ACTOR, type RunAuthority } from "../execution/authority.js"
import { refusalPath } from "../execution/decide.js"
import type { ToolScopeKey } from "../execution/policy.js"
import { renderRefusal } from "../execution/refusal.js"
import { parseMcpSource } from "../mcp/naming.js"
import { ALWAYS_LOADED, discoveryOf, type ServerTool, type ServerToolMetadata } from "./define.js"
import { toolParametersJsonSchema } from "./tool-json-schema.js"
import { scopedRunToolNames } from "./tool-scopes.js"

export interface ChatPreload {
  readonly tools: ReadonlyArray<string>
  readonly groups: ReadonlyArray<string>
}

export const SPECIAL_CHAT_PRELOAD: Readonly<Record<SpecialChat["kind"], ChatPreload>> = {
  capture: { tools: ["forward_message", "session_list", "session_move"], groups: [] },
  aside: {
    tools: [
      "wiki_search",
      "wiki_read_page",
      "wiki_list_pages",
      "session_search_transcripts",
      "session_read",
      "session_list",
      "spawn_agent",
      "session_send_message"
    ],
    groups: []
  },
  onboarding: {
    tools: ["wiki_create_page", "wiki_edit_page", "directives_get", "directives_set"],
    groups: ["onboarding"]
  }
}

export const SPACE_CHAT_PRELOAD: ChatPreload = {
  tools: ["space_board_read", "task_get", "task_start", "task_update", "task_finish"],
  groups: []
}

export const groupOf = (tool: ServerTool): string | undefined => {
  const server = parseMcpSource(tool.meta.source)?.serverName
  if (server !== undefined) return `mcp_${server.replace(/[^A-Za-z0-9_-]/g, "_")}`
  const discovery = discoveryOf(tool.definition)
  return discovery === undefined || discovery === ALWAYS_LOADED ? undefined : discovery.group
}

export const preloadToolNames = (
  tools: ReadonlyArray<ServerTool>,
  preload: ChatPreload
): ReadonlyArray<string> => {
  const available = new Set(tools.map((tool) => tool.definition.name))
  return [
    ...preload.tools.filter((name) => available.has(name)),
    ...preload.groups.flatMap((group) =>
      tools.filter((tool) => groupOf(tool) === group).map((tool) => tool.definition.name)
    )
  ]
}

const inputs = (
  ...sources: ReadonlyArray<readonly [input: string, ...tools: Array<string>]>
): ReadonlyArray<ToolInputSource> => sources.map(([input, ...tools]) => ({ input, tools }))

const sameTools = (
  fields: ReadonlyArray<string>,
  ...tools: Array<string>
): ReadonlyArray<ToolInputSource> => fields.map((input) => ({ input, tools }))

const browserActSources = sameTools(
  ["tab_ref", "profile_ref", "origin", "snapshot_ref"],
  "browser_snapshot",
  "browser_act",
  "browser_steps",
  "browser_upload",
  "browser_task"
)
const browserTabSources = inputs(["tab_ref", "browser_open", "browser_tabs"])
const sessionRefSources = inputs(["session_ref", "session_list"])
const autoRefSources = inputs(["automation_ref", "automation_list"])
const taskKeySources = inputs(["key", "space_board_read", "task_get"])
const gmailMsgSources = inputs(["message_ref", "email_search", "email_thread_read"])
const gmailThreadBatchSources = inputs(
  ["account_ref", "google_accounts_list"],
  ["thread_refs", "email_thread_search", "email_search", "email_thread_read"]
)
const wikiPathSources = inputs(["path", "wiki_search"])
const driveFileSources = inputs(["file_ref", "drive_search"])
const driveDocSources = inputs(["document_ref", "drive_search"])
const driveSheetSources = inputs(["spreadsheet_ref", "drive_search"])
const googleAccountSources = inputs(["account_ref", "google_accounts_list"])

const INPUT_SOURCES: Readonly<Record<string, ReadonlyArray<ToolInputSource>>> = {
  run_inspect: inputs(["session_ref", "session_list", "spawn_agent"]),
  code_mode: inputs(["script", "script_search", "script_save"]),
  script_get: inputs(["slug", "script_search", "script_save"]),
  script_manage: inputs(["slug", "script_search", "script_save", "script_get"]),
  workflow_get: inputs(["workflow_ref", "code_mode"]),
  workflow_retry: sameTools(["workflow_ref", "expected_version"], "workflow_get"),
  workflow_cancel: inputs(["workflow_ref", "workflow_get"]),
  session_read: inputs(["session_ref", "session_list", "session_search_transcripts"]),
  session_search_transcripts: sessionRefSources,
  session_send_message: sessionRefSources,
  session_rename: sessionRefSources,
  forward_message: sessionRefSources,
  session_archive: inputs(["session_refs", "session_list"]),
  session_move: inputs(["space_ref", "space_list"]),
  connection_item_read: inputs(["item", "connection_items_state"]),
  automation_list_runs: autoRefSources,
  automation_update: autoRefSources,
  automation_delete: autoRefSources,
  automation_run: autoRefSources,
  wiki_create_directory: inputs(["automation_ref", "automation_create", "automation_list"]),
  browser_snapshot: browserTabSources,
  browser_screenshot: browserTabSources,
  browser_wait: browserTabSources,
  browser_procedure: sameTools(["tab_ref", "procedure"], "browser_snapshot"),
  browser_task: browserTabSources,
  browser_close: browserTabSources,
  browser_pointer: sameTools(
    ["screenshot_ref", "tab_ref", "profile_ref", "origin"],
    "browser_screenshot"
  ),
  browser_act: browserActSources,
  browser_steps: browserActSources,
  browser_upload: browserActSources,
  browser_permission: sameTools(["request_ref", "tab_ref"], "browser_tabs"),
  vault_use_key: inputs(["name", "vault_list"]),
  vault_pay: inputs(["card", "vault_list"], ["tab_ref", "browser_tabs"], ["shop", "browser_tabs"]),
  vault_allow_payment_frame: inputs(["card", "vault_list"], ["frame", "vault_checkout"]),
  vault_checkout: inputs(
    ["card", "vault_list"],
    ["tab_ref", "browser_snapshot"],
    ["snapshot_ref", "browser_snapshot"]
  ),
  browser_ask_secret: sameTools(["tab_ref", "origin"], "browser_tabs", "browser_snapshot"),
  artifact_export: inputs([
    "artifact_ref",
    "artifact_save",
    "browser_screenshot",
    "exec_command",
    "chat_files_list"
  ]),
  artifact_delete: inputs(["refs", "artifact_save", "browser_screenshot", "exec_command"]),
  skill_update: inputs(["name", "skill"]),
  wiki_edit_page: inputs(["path", "wiki_search", "wiki_read_page"]),
  wiki_patch_page: inputs(["path", "wiki_search"], ["old_text", "wiki_read_page"]),
  wiki_page_history: inputs(["path", "wiki_search"], ["line", "wiki_read_page"]),
  wiki_links: wikiPathSources,
  wiki_archive_page: wikiPathSources,
  wiki_merge_page: sameTools(["path", "into"], "wiki_search"),
  wiki_move_page: wikiPathSources,
  wiki_restore_page: inputs(["path", "wiki_search"], ["at", "wiki_page_history"]),
  space_settings_update: inputs(["space_ref", "space_list"]),
  space_archive: inputs(["space_ref", "space_list"]),
  task_start: taskKeySources,
  task_update: taskKeySources,
  task_wait: taskKeySources,
  task_finish: taskKeySources,
  task_comment: taskKeySources,
  task_save_result: inputs(["task_ref", "space_board_read"]),
  task_move_here: inputs(["task_ref", "space_board_read"]),
  email_read: gmailMsgSources,
  email_reply: inputs(
    ["message_ref", "email_search", "email_thread_read"],
    ["attachments", "chat_files_list"]
  ),
  email_thread_read: inputs(["thread_ref", "email_search", "email_thread_search"]),
  email_send: inputs(["account_ref", "google_accounts_list"], ["attachments", "chat_files_list"]),
  email_draft: inputs(
    ["account_ref", "google_accounts_list"],
    ["reply_to_message_ref", "email_search", "email_thread_read"],
    ["attachments", "chat_files_list"]
  ),
  email_forward: gmailMsgSources,
  email_attachment_save: gmailMsgSources,
  email_unsubscribe: gmailMsgSources,
  email_update: gmailThreadBatchSources,
  email_trash: gmailThreadBatchSources,
  calendar_edit_event: inputs(
    ["event_ref", "calendar_search"],
    ["add_attachments", "drive_search", "drive_upload"]
  ),
  calendar_read_event: inputs(["event_id", "calendar_search"], ["account", "google_accounts_list"]),
  wiki_read_change: inputs(["page", "wiki_search", "wiki_list_changes"]),
  calendar_delete_event: inputs(["event_ref", "calendar_search"]),
  calendar_respond: inputs(["event_ref", "calendar_search"]),
  calendar_create_event: inputs(
    ["account_ref", "google_accounts_list"],
    ["attachments", "drive_search", "drive_upload"]
  ),
  drive_upload: inputs(["file", "chat_files_list"], ["account_ref", "google_accounts_list"]),
  drive_download: driveFileSources,
  drive_export: driveFileSources,
  drive_share_file: inputs(["file_ref", "drive_search", "drive_upload"]),
  drive_list_doc_tabs: driveDocSources,
  drive_read_doc: driveDocSources,
  drive_edit_doc: driveDocSources,
  drive_read_sheet: driveSheetSources,
  drive_update_sheet: driveSheetSources,
  drive_append_sheet_rows: driveSheetSources,
  drive_create_doc: googleAccountSources,
  drive_create_sheet: googleAccountSources
}

export const inputSourcesOf = (name: string): ReadonlyArray<ToolInputSource> | undefined =>
  INPUT_SOURCES[name]

export const catalogNameProblems = (tools: ReadonlyArray<ServerTool>): ReadonlyArray<string> => {
  const params = new Map(
    tools.map((tool) => {
      const properties = tool.entry(toolParametersJsonSchema).parameters["properties"]
      return [
        tool.definition.name,
        new Set(Predicate.isObject(properties) ? Object.keys(properties) : [])
      ] as const
    })
  )
  const unknown = (where: string) => (name: string) =>
    params.has(name) ? [] : [`${where} names ${name}, which is not a built-in tool`]
  const groups = new Set(tools.map(groupOf))
  const unknownGroup = (where: string) => (group: string) =>
    groups.has(group) ? [] : [`${where} names group ${group}, which no built-in tool has`]
  return [
    ...Object.entries(SPECIAL_CHAT_PRELOAD).flatMap(([kind, preload]) => [
      ...preload.tools.flatMap(unknown(`SPECIAL_CHAT_PRELOAD.${kind}`)),
      ...preload.groups.flatMap(unknownGroup(`SPECIAL_CHAT_PRELOAD.${kind}`))
    ]),
    ...SPACE_CHAT_PRELOAD.tools.flatMap(unknown("SPACE_CHAT_PRELOAD")),
    ...SPACE_CHAT_PRELOAD.groups.flatMap(unknownGroup("SPACE_CHAT_PRELOAD")),
    ...Object.entries(INPUT_SOURCES).flatMap(([name, sources]) => [
      ...unknown("INPUT_SOURCES")(name),
      ...sources.flatMap((source) => [
        ...(params.get(name)?.has(source.input) === false
          ? [`INPUT_SOURCES.${name} names input ${source.input}, which ${name} does not take`]
          : []),
        ...source.tools.flatMap(unknown(`INPUT_SOURCES.${name}.${source.input}`))
      ])
    ])
  ]
}

const TREE_AGENT_PRIVATE_SCOPES: ReadonlySet<ToolScopeKey> = new Set([
  "agent_research",
  "agent_code"
])

export const treeToolNames = (
  tools: ReadonlyArray<ServerTool>,
  scopes: Record<ToolScopeKey, ReadonlySet<string>>,
  activeScopes: ReadonlyArray<ToolScopeKey> = [],
  hidden: ReadonlySet<string> = new Set()
): ReadonlySet<string> => {
  const base = scopedRunToolNames(tools, scopes, "all", [], { kind: "tree" })
  const canSpawnAgents = base.has("spawn_agent") && !hidden.has("spawn_agent")
  const active = new Set(activeScopes)
  return new Set([
    ...base,
    ...tools
      .filter((tool) => {
        const privateScope = tool.meta.private_scope
        if (!tool.meta.internal_catalog || privateScope === undefined) return false
        return (
          active.has(privateScope) ||
          (canSpawnAgents && TREE_AGENT_PRIVATE_SCOPES.has(privateScope))
        )
      })
      .map((tool) => tool.definition.name)
  ])
}

const ownedByScopes = (
  metadata: ServerToolMetadata,
  scopes: ReadonlyArray<ToolScopeKey>
): boolean =>
  scopes.some(
    (scope) =>
      metadata.scopes.includes(scope) ||
      metadata.private_scope === scope ||
      (metadata.outcome && scope === "worker")
  )

export const ownedToolNames = (
  tools: ReadonlyArray<ServerTool>,
  scopes: ReadonlyArray<ToolScopeKey>
): ReadonlyArray<string> =>
  tools
    .filter(
      (tool) =>
        tool.meta.invocation_only !== true &&
        discoveryOf(tool.definition) !== ALWAYS_LOADED &&
        ownedByScopes(tool.meta, scopes)
    )
    .map((tool) => tool.definition.name)

const reachClause = (actor: RunAuthority["actor"]): string => {
  if (actor.kind !== ACTOR.agent) return "outside what this run may use"
  if (actor.mode === AGENT_MODE.research)
    return "not available to research agents: they read and research only"
  if (actor.mode === AGENT_MODE.code)
    return "not available to code agents: they work with files, the shell and code in their own folder"
  return "outside what this agent may use"
}

export const refusalText =
  (authority: RunAuthority): ((name: string, reason: "scope" | "denied") => string) =>
  (name: string, reason: "scope" | "denied"): string =>
    reason === "denied"
      ? renderRefusal({
          what: `${name} is not allowed in this run: the user turned this tool off`,
          rule: "user_deny",
          instead: [{ kind: "ask_user" }]
        })
      : renderRefusal({
          what: `${name} is ${reachClause(authority.actor)}`,
          rule: "reach",
          instead: refusalPath(authority.actor)
        })

const BROAD_SCOPES: ReadonlySet<ToolScopeKey> = new Set(["all", "space"])

export const applyToolCatalog = (
  entries: ReadonlyArray<ToolEntry>,
  context: {
    readonly scopes: ReadonlyArray<ToolScopeKey>
    readonly tools: ReadonlyMap<string, ServerTool>
  }
): ReadonlyArray<ToolEntry> => {
  const visible = entries.filter(
    (entry) => context.tools.get(entry.meta.name)?.meta.invocation_only !== true
  )
  const [primary] = context.scopes
  if (primary === undefined || !BROAD_SCOPES.has(primary)) return visible
  return visible.map((entry) => {
    const name = entry.meta.name
    const tool = context.tools.get(name)
    const sources = INPUT_SOURCES[name]
    const group = tool === undefined ? undefined : groupOf(tool)
    const deferred =
      (tool === undefined || discoveryOf(tool.definition) !== ALWAYS_LOADED) &&
      entry.meta.hosted !== true &&
      !(tool !== undefined && ownedByScopes(tool.meta, context.scopes))
    return {
      ...entry,
      meta: {
        ...entry.meta,
        deferred,
        ...(tool?.meta.code_mode === false ? { direct_only: true } : {}),
        ...(group === undefined ? {} : { group }),
        ...(sources === undefined ? {} : { input_sources: sources })
      }
    }
  })
}
