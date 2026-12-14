import { ACTOR, isUserAutomation, type Actor } from "../execution/authority.js"
import { readsOnly } from "../execution/impact.js"
import type { ToolScopeKey } from "../execution/policy.js"
import { SYSTEM_HANDLER } from "../persistence/automations/model.js"
import type { ServerTool, ServerToolMetadata } from "./define.js"

export const TOOL_SOURCE = {
  agents: "_agents",
  research: "_research",
  browser: "_browser",
  wiki: "_wiki",
  filesystem: "_filesystem",
  shell: "_shell",
  code: "_code"
} as const

type ToolSource = (typeof TOOL_SOURCE)[keyof typeof TOOL_SOURCE]

const fromSource = (metadata: ServerToolMetadata, ...among: ReadonlyArray<ToolSource>): boolean =>
  among.some((source) => source === metadata.source)

const USER_AUTOMATION_ACTOR = "user_automation"

const CODE_AGENT_SOURCES = new Set(["_code", "_filesystem", "_skills", "_system", "_web"])

const WORKER_EXCLUDED_SOURCES = new Set([
  "_automations",
  "_spaces",
  "_directives",
  "_goals",
  "_sessions",
  "_todos",
  "_chat",
  "_app",
  "_skills"
])

const OUTCOME_SCOPES: ReadonlySet<ToolScopeKey> = new Set([
  "worker",
  "prep",
  "read_only",
  "reports",
  "browser",
  "memory_capture",
  "chat_summary",
  "agent_research",
  "agent_code"
])

const SCOPE_RULES: Record<
  ToolScopeKey,
  {
    readonly internal: boolean
    readonly matches: (metadata: ServerToolMetadata) => boolean
  }
> = {
  none: { internal: false, matches: () => false },
  worker: {
    internal: true,
    matches: (metadata) => readsOnly(metadata) || !WORKER_EXCLUDED_SOURCES.has(metadata.source)
  },
  read_only: { internal: false, matches: readsOnly },
  prep: { internal: false, matches: readsOnly },
  reports: { internal: false, matches: readsOnly },
  browser: {
    internal: false,
    matches: (metadata) => readsOnly(metadata) || fromSource(metadata, TOOL_SOURCE.browser)
  },
  memory_capture: {
    internal: false,
    matches: (metadata) => readsOnly(metadata) && fromSource(metadata, TOOL_SOURCE.wiki)
  },
  chat_summary: { internal: false, matches: () => false },
  agent_research: { internal: false, matches: readsOnly },
  agent_code: {
    internal: false,
    matches: (metadata) =>
      (readsOnly(metadata) && CODE_AGENT_SOURCES.has(metadata.source)) ||
      fromSource(metadata, TOOL_SOURCE.filesystem, TOOL_SOURCE.shell, TOOL_SOURCE.code)
  },
  space: { internal: false, matches: () => true },
  all: { internal: false, matches: () => true }
}

const joinsScope = (metadata: ServerToolMetadata, scope: ToolScopeKey): boolean =>
  metadata.scopes.includes(scope) ||
  (metadata.outcome && OUTCOME_SCOPES.has(scope)) ||
  (metadata.internal_catalog && metadata.private_scope === scope)

const PREP_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "wiki_list_changes",
  "wiki_read_change",
  "wiki_page_history",
  "wiki_links"
])

export const scopedToolNames = (
  tools: ReadonlyArray<ServerTool>
): Record<ToolScopeKey, ReadonlySet<string>> => {
  const scopeNames = (scope: ToolScopeKey): ReadonlySet<string> => {
    const rule = SCOPE_RULES[scope]
    return new Set(
      tools
        .filter((tool) => {
          if (scope === "prep" && PREP_EXCLUDED_TOOLS.has(tool.definition.name)) return false
          const metadata = tool.meta
          return (
            ((rule.internal || !metadata.internal_catalog || metadata.invocation_only === true) &&
              rule.matches(metadata)) ||
            joinsScope(metadata, scope)
          )
        })
        .map((tool) => tool.definition.name)
    )
  }
  return {
    none: scopeNames("none"),
    worker: scopeNames("worker"),
    read_only: scopeNames("read_only"),
    reports: scopeNames("reports"),
    browser: scopeNames("browser"),
    all: scopeNames("all"),
    space: scopeNames("space"),
    prep: scopeNames("prep"),
    memory_capture: scopeNames("memory_capture"),
    chat_summary: scopeNames("chat_summary"),
    agent_research: scopeNames("agent_research"),
    agent_code: scopeNames("agent_code")
  }
}

export const scopedRunToolNames = (
  tools: ReadonlyArray<ServerTool>,
  scopes: ReturnType<typeof scopedToolNames>,
  primary: ToolScopeKey,
  intersections: ReadonlyArray<ToolScopeKey>,
  actor: Actor,
  shellByRules = false
): ReadonlySet<string> =>
  new Set(
    tools
      .filter((tool) => {
        return toolAvailableInScopes({
          tool,
          scopeNames: scopes,
          scopes: [primary, ...intersections],
          primaryScopes: [primary],
          actor,
          shellByRules
        })
      })
      .map((tool) => tool.definition.name)
  )

const NON_ASKING_SYSTEM_HANDLERS: ReadonlySet<string> = new Set([
  SYSTEM_HANDLER.events,
  SYSTEM_HANDLER.checkIn,
  SYSTEM_HANDLER.postPrep
])

export const isNonAskingSystemActor = (actor: Actor): boolean =>
  actor.kind === ACTOR.automation &&
  actor.handler !== undefined &&
  actor.handler !== null &&
  NON_ASKING_SYSTEM_HANDLERS.has(actor.handler)

const NON_ASKING_TOOLS: ReadonlySet<string> = new Set(["ask_user", "tell"])

export const toolAvailableInScopes = (input: {
  readonly tool: ServerTool
  readonly scopeNames: Record<ToolScopeKey, ReadonlySet<string>>
  readonly scopes: ReadonlyArray<ToolScopeKey>
  readonly primaryScopes: ReadonlyArray<ToolScopeKey | undefined>
  readonly actor: Actor
  readonly shellByRules?: boolean
}): boolean => {
  const metadata = input.tool.meta
  if (metadata.actor === USER_AUTOMATION_ACTOR && !isUserAutomation(input.actor)) return false
  if (isNonAskingSystemActor(input.actor) && NON_ASKING_TOOLS.has(input.tool.definition.name))
    return false
  const named = (scope: ToolScopeKey) => input.scopeNames[scope].has(input.tool.definition.name)
  if (metadata.internal_catalog && metadata.invocation_only !== true) {
    const privateScope = metadata.private_scope
    if (
      privateScope === undefined ||
      input.primaryScopes.length === 0 ||
      !input.primaryScopes.every((scope) => scope === privateScope) ||
      !input.scopes.includes(privateScope) ||
      input.scopes.includes("none")
    )
      return false
    return named(privateScope) && (!input.scopes.includes("worker") || named("worker"))
  }
  const byRules =
    input.shellByRules === true &&
    fromSource(metadata, TOOL_SOURCE.shell) &&
    input.scopes.filter((scope) => !input.primaryScopes.includes(scope)).every(named)
  return byRules || input.scopes.every(named)
}

const STRICT_UNATTENDED_SCOPES: ReadonlySet<ToolScopeKey> = new Set(["prep", "memory_capture"])

export const toolRunsUnattended = (
  tool: ServerTool,
  scopes: ReadonlyArray<ToolScopeKey>
): boolean => {
  const scope = tool.meta.unattended_scope
  return (
    scope !== undefined &&
    (scopes.includes(scope) || (!STRICT_UNATTENDED_SCOPES.has(scope) && scopes.includes("all")))
  )
}
