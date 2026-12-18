import { resolveModelCapabilities, type ModelProvider, type ToolEntry } from "@arden-hq/loop"
import { AGENT_MODE, type AgentMode } from "@arden-hq/protocol/chat"

import { ACTOR, authorityScopes, type RunAuthority } from "../execution/authority.js"
import { agentAccess } from "../execution/delegation.js"
import { refusalPath } from "../execution/decide.js"
import type { ToolScopeKey } from "../execution/policy.js"
import { renderRefusal } from "../execution/refusal.js"
import { DIRECT_TOOL, discoveryOf, type ServerTool } from "./define.js"
import { codeModeRefusal, sdkCall, type CodeModeSdk } from "./code-mode-sdk.js"
import { toolAvailableInScopes } from "./tool-scopes.js"
import { CODE_MODE_TOOL } from "../persistence/tools/tool-roles.js"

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

export const TOOL_REACH = { direct: "direct", codeMode: "code_mode" } as const
type ToolReach = (typeof TOOL_REACH)[keyof typeof TOOL_REACH]

export interface CodeModeBus {
  readonly sdk: CodeModeSdk
  readonly readOnly: boolean
}

const BROAD_SCOPES: ReadonlySet<ToolScopeKey> = new Set(["all", "space"])

const ownedByNarrowScope = (tool: ServerTool, scope: ToolScopeKey): boolean =>
  !BROAD_SCOPES.has(scope) && (tool.meta.private_scope === scope || tool.meta.outcome)

const reachOf = (entry: ToolEntry): ToolReach =>
  entry.meta.host?.["reach"] === TOOL_REACH.codeMode ? TOOL_REACH.codeMode : TOOL_REACH.direct

export const modelToolEntries = (entries: ReadonlyArray<ToolEntry>): ReadonlyArray<ToolEntry> =>
  entries.some((entry) => entry.meta.name === CODE_MODE_TOOL)
    ? entries.filter((entry) => reachOf(entry) === TOOL_REACH.direct)
    : entries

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
    const direct =
      discoveryOf(tool.definition) === DIRECT_TOOL ||
      ownedByNarrowScope(tool, context.scope) ||
      codeModeRefusal(tool, { inScope: true, readOnly: context.bus.readOnly }) !== undefined
    return [
      {
        ...entry,
        meta: {
          ...entry.meta,
          host: {
            ...entry.meta.host,
            reach: direct ? TOOL_REACH.direct : TOOL_REACH.codeMode,
            ...(direct || path === undefined ? {} : { sdk: sdkCall(path) })
          }
        }
      }
    ]
  })
