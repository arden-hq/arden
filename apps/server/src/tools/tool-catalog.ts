import { resolveModelCapabilities, type ModelProvider, type ToolEntry } from "@arden-hq/loop"
import { AGENT_MODE, type AgentMode } from "@arden-hq/protocol/chat"

import type { SpecialChat } from "../context/special-chat.js"
import { ACTOR, authorityScopes, type RunAuthority } from "../execution/authority.js"
import { agentAccess } from "../execution/delegation.js"
import { refusalPath } from "../execution/decide.js"
import type { ToolScopeKey } from "../execution/policy.js"
import { renderRefusal } from "../execution/refusal.js"
import { parseMcpSource } from "../mcp/naming.js"
import { ALWAYS_LOADED, discoveryOf, type ServerTool, type ServerToolMetadata } from "./define.js"
import { toolAvailableInScopes } from "./tool-scopes.js"

export type AgentToolModel = string | { readonly from: "parent" | "background" }

export interface AgentToolCatalog {
  readonly agentTools: (input: {
    readonly mode: AgentMode
    readonly required: ReadonlyArray<string>
    readonly model: AgentToolModel
  }) => Promise<ReadonlySet<string>>
  readonly agentModes: (tool: ServerTool) => ReadonlyArray<AgentMode>
}

export const inToolCatalog = (tool: ServerTool | undefined): boolean =>
  tool?.meta.invocation_only !== true

export const makeAgentToolCatalog = (options: {
  readonly run: { readonly authority: RunAuthority; readonly runId: string }
  readonly tools: ReadonlyMap<string, ServerTool>
  readonly scopeNames: Record<ToolScopeKey, ReadonlySet<string>>
  readonly omitTools: ReadonlySet<string> | undefined
  readonly deniedTools: () => Promise<ReadonlySet<string>>
  readonly provider: () => ModelProvider | undefined
  readonly parent: () => Promise<string | null | undefined>
  readonly background: () => Promise<string | null>
}): AgentToolCatalog => {
  const { run } = options
  const inMode = (tool: ServerTool, mode: AgentMode): boolean => {
    if (!inToolCatalog(tool) || options.omitTools?.has(tool.definition.name)) return false
    const actor = run.authority.actor
    if (actor.kind === ACTOR.agent && actor.mode !== AGENT_MODE.work && actor.mode !== mode)
      return false
    const access = agentAccess(run.authority, { mode, parentRunId: run.runId })
    const scopes = authorityScopes(access)
    return toolAvailableInScopes({
      tool,
      scopeNames: options.scopeNames,
      scopes,
      primaryScopes: [scopes[0]],
      actor: access.actor
    })
  }
  return {
    agentModes: (tool) => Object.values(AGENT_MODE).filter((mode) => inMode(tool, mode)),
    agentTools: async ({ mode, required, model }) => {
      const denied = await options.deniedTools()
      const visible = required.filter((name) => {
        const tool = options.tools.get(name)
        return tool !== undefined && !denied.has(name) && inMode(tool, mode)
      })
      const hosted = (name: string) => options.tools.get(name)?.meta.hosted === true
      if (!visible.some(hosted)) return new Set(visible)
      const selected = typeof model === "string" ? model : await options[model.from]()
      const provider = options.provider()
      const supported =
        selected == null || provider === undefined
          ? []
          : (await resolveModelCapabilities({ provider, model: selected })).hostedTools
      return new Set(visible.filter((name) => !hosted(name) || supported.includes(name)))
    }
  }
}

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

export const catalogNameProblems = (tools: ReadonlyArray<ServerTool>): ReadonlyArray<string> => {
  const names = new Set(tools.map((tool) => tool.definition.name))
  const unknown = (where: string) => (name: string) =>
    names.has(name) ? [] : [`${where} names ${name}, which is not a built-in tool`]
  const groups = new Set(tools.map(groupOf))
  const unknownGroup = (where: string) => (group: string) =>
    groups.has(group) ? [] : [`${where} names group ${group}, which no built-in tool has`]
  return [
    ...Object.entries(SPECIAL_CHAT_PRELOAD).flatMap(([kind, preload]) => [
      ...preload.tools.flatMap(unknown(`SPECIAL_CHAT_PRELOAD.${kind}`)),
      ...preload.groups.flatMap(unknownGroup(`SPECIAL_CHAT_PRELOAD.${kind}`))
    ]),
    ...SPACE_CHAT_PRELOAD.tools.flatMap(unknown("SPACE_CHAT_PRELOAD")),
    ...SPACE_CHAT_PRELOAD.groups.flatMap(unknownGroup("SPACE_CHAT_PRELOAD"))
  ]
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
        inToolCatalog(tool) &&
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
  const visible = entries.filter((entry) => inToolCatalog(context.tools.get(entry.meta.name)))
  const [primary] = context.scopes
  if (primary === undefined || !BROAD_SCOPES.has(primary)) return visible
  return visible.map((entry) => {
    const name = entry.meta.name
    const tool = context.tools.get(name)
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
        ...(group === undefined ? {} : { group })
      }
    }
  })
}
