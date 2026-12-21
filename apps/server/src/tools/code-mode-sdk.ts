import { mayEndTurn, renderToolSignature } from "@arden-hq/loop"
import { readsOnly } from "../execution/impact.js"
import { parseMcpSource } from "../mcp/naming.js"
import { DIRECT_TOOL, discoveryOf, type ServerTool } from "./define.js"

const NAMESPACE_OF_GROUP = {
  email: "mail",
  email_organize: "mail",
  calendar: "calendar",
  drive: "drive",
  drive_files: "drive",
  wiki_upkeep: "wiki",
  wiki_admin: "wiki",
  tasks: "tasks",
  task_contract: "tasks",
  space: "space",
  automations: "automations",
  run_events: "automations",
  run_outcome: "outcome",
  web_browser: "browser",
  web_browser_tasks: "browser",
  web_browser_sign_in: "browser",
  sessions: "sessions",
  files: "files",
  shell: "shell",
  web: "web",
  todos: "todos",
  time: "time",
  health: "health",
  connection_items: "connections",
  scripts: "scripts",
  workflows: "workflows",
  vault: "vault",
  computer_control: "computer",
  skills: "skills",
  agents: "agents",
  arden_settings: "settings",
  output: "output",
  research: "research",
  onboarding: "onboarding",
  chat_summary: "chat_summary"
} as const

type ToolGroup = keyof typeof NAMESPACE_OF_GROUP
type BuiltinNamespace = (typeof NAMESPACE_OF_GROUP)[ToolGroup]

const NAME_PREFIXES: Readonly<Record<BuiltinNamespace, ReadonlyArray<string>>> = {
  mail: ["email_"],
  calendar: ["calendar_"],
  drive: ["drive_"],
  wiki: ["wiki_"],
  tasks: ["task_"],
  space: ["space_"],
  automations: ["automation_"],
  outcome: [],
  browser: ["browser_"],
  sessions: ["session_"],
  files: ["file_"],
  shell: [],
  web: ["web_"],
  todos: ["todo_"],
  time: [],
  health: ["health_"],
  connections: ["connection_"],
  scripts: ["script_"],
  workflows: ["workflow_"],
  vault: ["vault_"],
  computer: ["computer_"],
  skills: ["skill_"],
  agents: ["agent_"],
  settings: [],
  output: [],
  research: [],
  onboarding: ["onboarding_"],
  chat_summary: []
}

const MCP_NAMESPACE = "mcp"

const SDK_FN_OVERRIDES: Readonly<Record<string, string>> = {
  exec_command: "run",
  write_stdin: "stdin",
  file_search_text: "search"
}

export interface SdkPath {
  readonly namespace: string
  readonly server: string | undefined
  readonly fn: string
}

export interface SdkIndex {
  readonly [namespace: string]: {
    readonly [key: string]: string | { readonly [fn: string]: string }
  }
}

export interface CodeModeSdk {
  readonly pathOf: (name: string) => SdkPath | undefined
  readonly resolve: (requested: string) => string | undefined
  readonly index: (names: Iterable<string>) => SdkIndex
}

export type CodeModeRefusal = "scope" | "direct_only" | "hosted" | "ends_turn"

export const codeModeRefusal = (
  tool: ServerTool,
  reach: { readonly inScope: boolean; readonly readOnly: boolean }
): CodeModeRefusal | undefined => {
  if (!reach.inScope || (reach.readOnly && !readsOnly(tool.meta))) return "scope"
  if (!tool.meta.code_mode) return "direct_only"
  if (tool.meta.hosted === true) return "hosted"
  if (mayEndTurn(tool.meta)) return "ends_turn"
  return undefined
}

const sdkShortCall = (path: SdkPath): string =>
  path.server === undefined
    ? `${path.namespace}.${path.fn}`
    : `${path.namespace}.${path.server}.${path.fn}`

export const sdkCall = (path: SdkPath): string => `arden.${sdkShortCall(path)}`

export const sdkNamespace = (path: SdkPath): string =>
  path.server === undefined ? path.namespace : `${path.namespace}.${path.server}`

export const coreSdkSignature = (
  callName: string,
  parameters: Readonly<Record<string, unknown>>
): string => renderToolSignature({ name: callName, parameters, includeReturn: false })

export const makeCodeModeSdk = (tools: ReadonlyArray<ServerTool>): CodeModeSdk => {
  const claims = new Map<string, Array<{ readonly name: string; readonly path: SdkPath }>>()
  const allNames = new Set<string>()
  for (const tool of tools) {
    allNames.add(tool.definition.name)
    const path = pathOf(tool)
    if (path === undefined) continue
    const key = sdkCall(path)
    claims.set(key, [...(claims.get(key) ?? []), { name: tool.definition.name, path }])
  }
  const paths = new Map(
    [...claims.values()].flatMap(([claim, ...others]) =>
      claim === undefined || others.length > 0 ? [] : [[claim.name, claim.path] as const]
    )
  )
  const byCall = new Map<string, string>()
  for (const [name, path] of paths) {
    byCall.set(sdkCall(path), name)
    byCall.set(sdkShortCall(path), name)
  }
  return {
    pathOf: (name) => paths.get(name),
    resolve: (requested) => {
      const trimmed = requested.trim()
      if (trimmed.length === 0) return undefined
      if (allNames.has(trimmed)) return trimmed
      return byCall.get(trimmed)
    },
    index: (names) => {
      const index: Record<string, Record<string, string | Record<string, string>>> = {}
      for (const name of [...names].sort()) {
        const path = paths.get(name)
        if (path === undefined) continue
        const namespace = (index[path.namespace] ??= {})
        if (path.server === undefined) {
          namespace[path.fn] = name
          continue
        }
        const current = namespace[path.server]
        namespace[path.server] = {
          ...(typeof current === "object" ? current : {}),
          [path.fn]: name
        }
      }
      return index
    }
  }
}

export const sdkNamespaceProblems = (tools: ReadonlyArray<ServerTool>): ReadonlyArray<string> => {
  const calls = new Map<string, number>()
  for (const tool of tools) {
    const path = pathOf(tool)
    if (path !== undefined) calls.set(sdkCall(path), (calls.get(sdkCall(path)) ?? 0) + 1)
  }
  return tools.flatMap((tool) => {
    const discovery = discoveryOf(tool.definition)
    if (discovery === undefined || discovery === DIRECT_TOOL) return []
    const name = tool.definition.name
    if (!isToolGroup(discovery.group))
      return [`${name} has group ${discovery.group}, which maps to no Code Mode namespace`]
    const path = pathOf(tool)
    return path === undefined || (calls.get(sdkCall(path)) ?? 0) < 2
      ? []
      : [`${name} takes the same Code Mode name as another tool in arden.${path.namespace}`]
  })
}

const isToolGroup = (group: string): group is ToolGroup => Object.hasOwn(NAMESPACE_OF_GROUP, group)

const identifier = (text: string): string => {
  const escaped = text.replace(
    /^[0-9]|[^A-Za-z0-9_]/gu,
    (character) => `$${character.codePointAt(0)?.toString(16)}$`
  )
  return escaped in Object.prototype || ["then", "toJSON"].includes(escaped)
    ? `$${escaped}`
    : escaped
}

const stripPrefix = (name: string, prefixes: ReadonlyArray<string>): string => {
  const prefix = prefixes.find(
    (candidate) => name.startsWith(candidate) && name.length > candidate.length
  )
  return prefix === undefined ? name : name.slice(prefix.length)
}

const pathOf = (tool: ServerTool): SdkPath | undefined => {
  const name = tool.definition.name
  const server = parseMcpSource(tool.meta.source)?.serverName
  if (server !== undefined) {
    const prefix = `mcp__${server}__`
    return {
      namespace: MCP_NAMESPACE,
      server: identifier(server),
      fn: identifier(name.startsWith(prefix) ? name.slice(prefix.length) : name)
    }
  }
  const discovery = discoveryOf(tool.definition)
  if (discovery === undefined || discovery === DIRECT_TOOL) return undefined
  if (!isToolGroup(discovery.group))
    return { namespace: identifier(discovery.group), server: undefined, fn: identifier(name) }
  const namespace = NAMESPACE_OF_GROUP[discovery.group]
  const override = SDK_FN_OVERRIDES[name]
  return {
    namespace,
    server: undefined,
    fn: identifier(override ?? stripPrefix(name, NAME_PREFIXES[namespace]))
  }
}
