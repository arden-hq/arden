import {
  mayEndTurn,
  resolveModelCapabilities,
  type ModelProvider,
  type ToolEntry
} from "@arden-hq/loop"
import { AGENT_MODE, type AgentMode } from "@arden-hq/protocol/chat"

import { ACTOR, authorityScopes, type RunAuthority } from "../execution/authority.js"
import { agentAccess } from "../execution/delegation.js"
import { refusalPath } from "../execution/decide.js"
import type { ToolScopeKey } from "../execution/policy.js"
import { renderRefusal } from "../execution/refusal.js"
import { DIRECT_TOOL, discoveryOf, type ServerTool } from "./define.js"
import { codeModeRefusal, sdkCall, type CodeModeSdk } from "./code-mode-sdk.js"
import { toolAvailableInScopes } from "./tool-scopes.js"
import { COMMAND_TOOL } from "../persistence/permissions/command-policy.js"
import {
  AGENT_MESSAGE_TOOL,
  CODE_MODE_TOOL,
  RUN_ACTION_TOOL,
  SPAWN_AGENT_TOOL
} from "../persistence/tools/tool-roles.js"
import { SEND_MESSAGE_TOOL_NAME } from "../persistence/transcript/delivered-messages.js"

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

export const TOOL_REACH = { direct: "direct", codeMode: "code_mode", action: "action" } as const
type ToolReach = (typeof TOOL_REACH)[keyof typeof TOOL_REACH]

export interface CodeModeBus {
  readonly sdk: CodeModeSdk
  readonly readOnly: boolean
}

const BROAD_SCOPES: ReadonlySet<ToolScopeKey> = new Set(["all", "space"])

const STATIC_CORE: ReadonlySet<string> = new Set([
  "ask_user",
  SEND_MESSAGE_TOOL_NAME,
  "no_reply",
  "skill",
  CODE_MODE_TOOL,
  RUN_ACTION_TOOL,
  SPAWN_AGENT_TOOL,
  AGENT_MESSAGE_TOOL,
  COMMAND_TOOL,
  "write_stdin",
  "file_read",
  "file_write",
  "file_edit"
])

const ownedByNarrowScope = (tool: ServerTool, scope: ToolScopeKey): boolean =>
  !BROAD_SCOPES.has(scope) && (tool.meta.private_scope === scope || tool.meta.outcome)

export const toolReach = (
  tool: ServerTool,
  context: { readonly scope: ToolScopeKey; readonly readOnly: boolean }
): ToolReach => {
  if (STATIC_CORE.has(tool.definition.name) || mayEndTurn(tool.meta) || tool.meta.hosted === true)
    return TOOL_REACH.direct
  const action =
    discoveryOf(tool.definition) === DIRECT_TOOL ||
    ownedByNarrowScope(tool, context.scope) ||
    codeModeRefusal(tool, { inScope: true, readOnly: context.readOnly }) !== undefined
  return action ? TOOL_REACH.action : TOOL_REACH.codeMode
}

const reachOf = (entry: ToolEntry): ToolReach => {
  const reach = entry.meta.host?.["reach"]
  return reach === TOOL_REACH.codeMode || reach === TOOL_REACH.action ? reach : TOOL_REACH.direct
}

export const modelToolEntries = (entries: ReadonlyArray<ToolEntry>): ReadonlyArray<ToolEntry> => {
  const declared = new Set(entries.map((entry) => entry.meta.name))
  const routed: Record<ToolReach, boolean> = {
    direct: false,
    code_mode: declared.has(CODE_MODE_TOOL),
    action: declared.has(RUN_ACTION_TOOL)
  }
  return entries.filter((entry) => !routed[reachOf(entry)])
}

export const reachToolEntries = (
  entries: ReadonlyArray<ToolEntry>,
  context: {
    readonly tools: ReadonlyMap<string, ServerTool>
    readonly scope: ToolScopeKey
    readonly bus: CodeModeBus
  }
): ReadonlyArray<ToolEntry> =>
  entries.flatMap((entry) => {
    const tool = context.tools.get(entry.meta.name)
    if (tool === undefined || !inToolCatalog(tool)) return []
    const path = context.bus.sdk.pathOf(entry.meta.name)
    const reach = toolReach(tool, { scope: context.scope, readOnly: context.bus.readOnly })
    return [
      {
        ...entry,
        meta: {
          ...entry.meta,
          host: {
            ...entry.meta.host,
            reach,
            ...(reach !== TOOL_REACH.codeMode || path === undefined ? {} : { sdk: sdkCall(path) })
          }
        }
      }
    ]
  })
