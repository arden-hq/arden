import {
  addCost,
  MODEL_PROVIDER_PROTOCOL,
  PROVIDER_ERROR_CODE,
  providerErrorCode,
  type ModelProvider,
  type ProviderErrorCode
} from "@arden-hq/loop"
import { parseJsonBody, parseJsonText } from "@arden-hq/protocol/common"
import {
  LOCAL_CAPABILITY_HEADER,
  OFFERED_TOOLS,
  type ConfiguredServerReady
} from "@arden-hq/protocol/daemon"
import {
  MCP_AUTH,
  MCP_CONNECTION_STATUS,
  MCP_DIAGNOSTICS,
  MCP_FOLDER,
  MCP_SERVER_DETAIL,
  MCP_TRANSPORT,
  mcpDecoders,
  mcpRequests,
  mcpRoutes,
  type McpServer
} from "@arden-hq/protocol/mcp"
import {
  PERMISSION_PATH_ACCESS,
  PERMISSION_RULE_DECISION,
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_SUBJECT,
  PERMISSION_TOOL_OWNER,
  permissionDecoders,
  permissionRoutes
} from "@arden-hq/protocol/permissions"
import {
  DEFAULT_INTELLIGENCE_SETTINGS,
  INTELLIGENCE_SETTINGS_CHANGE,
  intelligenceSettingsRequests,
  type IntelligenceSettingsPatch
} from "@arden-hq/protocol/settings"
import { toolDecoders, toolRoutes } from "@arden-hq/protocol/tools"
import { writeAtomicSync } from "@arden-hq/std/atomic-file"
import { sleep } from "@arden-hq/std/sleep"
import { randomBytes } from "node:crypto"
import { skipsCards } from "../execution/decide.js"
import { readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join, resolve } from "node:path"
import type { HostedServerOptions } from "../config/options.js"
import { ownerDataDirectory } from "../config/service.js"
import { LOCAL_ACCESS_HOST, type LocalAccess } from "../http/middleware/local-only.js"
import { mcpSource } from "../mcp/naming.js"
import type { ModelHost } from "../models/host.js"
import type { RequestActor, SessionModelProvider } from "../models/provider.js"
import { cliAccessPath, publishCliAccess, withdrawCliAccess } from "../runtime/cli-access.js"
import {
  ALL_TOOLS_PROFILE,
  isMcpSourceName,
  isMcpToolName,
  TOOL_PROFILE,
  type ToolProfile
} from "../tools/tool-profile.js"
import { modelsFor } from "./models.js"
import { makeRequestBudget, type PrepareRequest, type RequestUsage } from "./request-budget.js"
import { SettingsError, type Settings } from "./settings.js"

interface Usage extends RequestUsage {
  promptTokens: number
  completionTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number | null
  budgetExhausted: boolean
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0

const dollars = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined

const readUsage = (file: string): Usage => {
  try {
    const v = parseJsonText(readFileSync(file, "utf8")) as Partial<Record<keyof Usage, unknown>>
    return {
      modelRequests: count(v.modelRequests),
      ...(v.agentWrapUps === undefined ? {} : { agentWrapUps: count(v.agentWrapUps) }),
      ...(v.agentLaunchesRefused === undefined
        ? {}
        : { agentLaunchesRefused: count(v.agentLaunchesRefused) }),
      ...(v.agentRequestsRefused === undefined
        ? {}
        : { agentRequestsRefused: count(v.agentRequestsRefused) }),
      promptTokens: count(v.promptTokens),
      completionTokens: count(v.completionTokens),
      cacheReadTokens: count(v.cacheReadTokens),
      cacheWriteTokens: count(v.cacheWriteTokens),
      costUsd: dollars(v.costUsd) ?? null,
      budgetExhausted: v.budgetExhausted === true
    }
  } catch {
    return {
      modelRequests: 0,
      promptTokens: 0,
      completionTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      budgetExhausted: false
    }
  }
}

const REFUSED_BEFORE_RUNNING: ReadonlySet<ProviderErrorCode | undefined> = new Set([
  PROVIDER_ERROR_CODE.contextLengthExceeded,
  PROVIDER_ERROR_CODE.rateLimited,
  PROVIDER_ERROR_CODE.providerAuth,
  PROVIDER_ERROR_CODE.requestInvalid,
  PROVIDER_ERROR_CODE.modelUnavailable
])

export const REQUEST_LIMIT_REACHED = "The settings file's model-request limit is reached"

export interface MeterOptions {
  readonly file: string
  readonly maxModelRequests: number | undefined
  readonly toolSearch: boolean | undefined
}

export const meteredProvider = (
  provider: ModelProvider,
  options: MeterOptions
): SessionModelProvider => {
  const usage = readUsage(options.file)
  const save = (): void => writeAtomicSync(options.file, `${JSON.stringify(usage, null, 2)}\n`)
  save()
  const budget =
    options.maxModelRequests === undefined
      ? undefined
      : makeRequestBudget(options.maxModelRequests, usage, save)
  const metered = (
    stream: ModelProvider["stream"],
    prepare: PrepareRequest | undefined
  ): ModelProvider["stream"] =>
    async function* (request) {
      if (
        options.maxModelRequests !== undefined &&
        usage.modelRequests >= options.maxModelRequests
      ) {
        usage.budgetExhausted = true
        save()
        throw new Error(REQUEST_LIMIT_REACHED)
      }
      const prepared = prepare?.(request) ?? request
      usage.modelRequests += 1
      let accounted = false
      try {
        for await (const item of await stream(prepared)) {
          if (typeof item === "object" && item !== null && "usage" in item) {
            accounted = true
            const used = item.usage as Record<string, unknown>
            usage.promptTokens += count(used["prompt_tokens"])
            usage.completionTokens += count(used["completion_tokens"])
            usage.cacheReadTokens += count(used["cache_read_tokens"])
            usage.cacheWriteTokens += count(used["cache_write_tokens"])
            usage.costUsd = addCost(usage.costUsd ?? undefined, dollars(used["cost"])) ?? null
          }
          yield item
        }
      } catch (error) {
        accounted = REFUSED_BEFORE_RUNNING.has(providerErrorCode(error))
        throw error
      } finally {
        if (!accounted) usage.costUsd = null
        save()
      }
    }
  const { capabilities, openSession } = provider
  const forRun = (actor?: RequestActor): ModelProvider => {
    const prepare = budget?.prepareFor(actor)
    return {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      ...(capabilities === undefined
        ? {}
        : {
            capabilities: async (model: string) => {
              const own = await capabilities(model)
              return options.toolSearch === false ? { ...own, toolSearch: "none" as const } : own
            }
          }),
      ...(openSession === undefined
        ? {}
        : {
            openSession: async () => {
              const session = await openSession()
              return {
                stream: metered((request) => session.stream(request), prepare),
                close: () => session.close()
              }
            }
          }),
      stream: metered((request) => provider.stream(request), prepare)
    }
  }
  return budget === undefined
    ? forRun()
    : { ...forRun(), requestBudget: { forRun, reserveAgent: budget.reserveAgent } }
}

export type ToolSettings = Pick<Settings, "tools" | "blockedTools" | "mcpServers">

export const toolProfileFromSettings = (settings: ToolSettings): ToolProfile => {
  if (settings.tools !== undefined) {
    return {
      kind: TOOL_PROFILE.only,
      tools: settings.tools,
      sources: (settings.mcpServers ?? []).map((server) => mcpSource(server.name))
    }
  }
  if (settings.blockedTools !== undefined) {
    return {
      kind: TOOL_PROFILE.without,
      tools: settings.blockedTools.tools,
      sources: settings.blockedTools.sources
    }
  }
  return ALL_TOOLS_PROFILE
}

type RuleSubject =
  | { readonly kind: typeof PERMISSION_RULE_SUBJECT.tool; readonly tool: string }
  | {
      readonly kind: typeof PERMISSION_RULE_SUBJECT.path
      readonly path: string
      readonly access: typeof PERMISSION_PATH_ACCESS.change
    }

type ServerRequest = (path: string, init?: RequestInit) => Promise<Response>

interface AppliedSettings {
  readonly offeredTools: ReadonlyArray<string> | undefined
  readonly toolsWithoutRule: ReadonlyArray<string>
  readonly mcpServers: ReadonlyArray<string>
}

const jsonHeaders = { "content-type": "application/json" }

const failureText = (server: McpServer): string => {
  if (server.diagnostics.kind === MCP_DIAGNOSTICS.captured) return server.diagnostics.text
  return server.detail.kind === MCP_SERVER_DETAIL.shown ? server.detail.text : "null"
}

const applySettings = async ({
  request,
  settings,
  env,
  signal
}: {
  readonly request: ServerRequest
  readonly settings: Settings
  readonly env: NodeJS.ProcessEnv
  readonly signal?: AbortSignal
}): Promise<AppliedSettings> => {
  const call = async (path: string, method = "GET", body?: string): Promise<unknown> => {
    const response = await request(path, {
      method,
      headers: jsonHeaders,
      ...(body === undefined ? {} : { body }),
      ...(signal === undefined ? {} : { signal })
    })
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
    return parseJsonBody(response)
  }
  const held = permissionDecoders
    .rules(await call(permissionRoutes.rules))
    .rules.filter((e) => e.list.kind === PERMISSION_RULE_LIST.global)
  const rule = async (
    decision: typeof PERMISSION_RULE_DECISION.allow | typeof PERMISSION_RULE_DECISION.never,
    subject: RuleSubject
  ): Promise<boolean> => {
    const existing = held.find((e) =>
      subject.kind === PERMISSION_RULE_SUBJECT.tool
        ? e.subject.kind === PERMISSION_RULE_SUBJECT.tool &&
          e.subject.tool === subject.tool &&
          e.subject.owner.kind === PERMISSION_TOOL_OWNER.arden
        : e.subject.kind === PERMISSION_RULE_SUBJECT.path &&
          e.subject.path === subject.path &&
          e.subject.access === subject.access
    )
    if (existing !== undefined) {
      if (existing.decision !== decision)
        await call(
          `${permissionRoutes.rules}/${encodeURIComponent(existing.id)}`,
          "PATCH",
          JSON.stringify({ decision })
        )
      return true
    }
    const response = await request(permissionRoutes.rules, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ list: { kind: PERMISSION_RULE_LIST.global }, decision, subject }),
      ...(signal === undefined ? {} : { signal })
    })
    const detail = await response.text()
    if (response.status === 422) return false
    if (response.status === 409) return true
    if (!response.ok) throw new Error(`Permission rule: ${response.status} ${detail}`)
    return true
  }

  if (settings.automations === false) {
    const { automations } = (await call("/automations")) as {
      readonly automations: ReadonlyArray<{ readonly task_id: string; readonly enabled: boolean }>
    }
    if (automations.some((a) => a.enabled && !settings.keepAutomations?.includes(a.task_id)))
      throw new SettingsError("An Automation was still enabled after startup")
  }

  const mcpServers = settings.mcpServers ?? []
  if (mcpServers.length > 0) {
    const present = new Set(
      mcpDecoders.list(await call(mcpRoutes.collection)).servers.map((s) => s.name)
    )
    for (const server of mcpServers) {
      if (present.has(server.name)) await call(mcpRoutes.server(server.name), "DELETE")
      if ("url" in server) {
        const set: Record<string, string> = {}
        for (const [name, source] of Object.entries(server.headers ?? {})) {
          const value = env[source]
          if (value === undefined)
            throw new SettingsError(`Missing ${source} for MCP server ${server.name}`)
          set[name] = value
        }
        await call(
          mcpRoutes.collection,
          "POST",
          mcpRequests.create({
            name: server.name,
            transport: {
              type: MCP_TRANSPORT.http,
              url: server.url,
              auth: Object.keys(set).length > 0 ? MCP_AUTH.headers : MCP_AUTH.none,
              headers: { set, retain: [] }
            }
          })
        )
        continue
      }
      const set: Record<string, string> = {}
      for (const [name, source] of Object.entries(server.environment ?? {})) {
        const value = env[source]
        if (value === undefined)
          throw new SettingsError(`Missing ${source} for MCP server ${server.name}`)
        set[name] = value
      }
      await call(
        mcpRoutes.collection,
        "POST",
        mcpRequests.create({
          name: server.name,
          transport: {
            type: MCP_TRANSPORT.stdio,
            command: server.command,
            args: server.args,
            environment: { set, retain: [] },
            cwd:
              server.cwd === undefined
                ? { kind: MCP_FOLDER.keep }
                : { kind: MCP_FOLDER.folder, path: server.cwd }
          }
        })
      )
    }
    const wanted = new Set(mcpServers.map((s) => s.name))
    const deadline = performance.now() + 60_000
    for (;;) {
      signal?.throwIfAborted()
      const servers = mcpDecoders
        .list(await call(mcpRoutes.collection))
        .servers.filter((s) => wanted.has(s.name))
      const failed = servers.find((s) => s.status === MCP_CONNECTION_STATUS.failed)
      if (failed !== undefined)
        throw new SettingsError(`MCP server ${failed.name} failed: ${failureText(failed)}`)
      if (
        servers.length === wanted.size &&
        servers.every((s) => s.status === MCP_CONNECTION_STATUS.connected)
      )
        break
      if (performance.now() > deadline)
        throw new SettingsError(
          `MCP servers did not connect in 60 s: ${[...wanted]
            .map((name) => `${name} (${servers.find((s) => s.name === name)?.status ?? "missing"})`)
            .join(", ")}`
        )
      await sleep(200, signal)
    }
  }

  const catalog = toolDecoders.catalog(await call(toolRoutes.catalog))
  if (settings.tools !== undefined) {
    const names = new Set(catalog.tools.map((tool) => tool.name))
    for (const name of settings.tools) {
      if (!names.has(name)) throw new SettingsError(`Unknown tool: ${name}`)
    }
  }
  if (settings.blockedTools !== undefined) {
    const mcpBlockedTools = settings.blockedTools.tools.filter(isMcpToolName)
    const mcpBlockedSources = settings.blockedTools.sources.filter(isMcpSourceName)
    if (mcpBlockedTools.length > 0 || mcpBlockedSources.length > 0) {
      const servers = mcpDecoders.list(await call(mcpRoutes.collection)).servers
      const knownMcpSources = new Set(servers.map((server) => mcpSource(server.name)))
      const knownMcpTools = new Set(
        servers.flatMap((server) => server.tools.map((tool) => tool.fullName))
      )
      for (const name of mcpBlockedTools) {
        if (!knownMcpTools.has(name)) throw new SettingsError(`Unknown tool: ${name}`)
      }
      for (const source of mcpBlockedSources) {
        if (!knownMcpSources.has(source)) throw new SettingsError(`Unknown tool source: ${source}`)
      }
    }
  }
  const offered =
    settings.tools !== undefined || settings.blockedTools !== undefined
      ? new Set(catalog.tools.map((tool) => tool.name))
      : undefined
  const toolsWithoutRule: Array<string> = []
  if (offered !== undefined) {
    const entries = catalog.tools.filter((tool) => offered.has(tool.name))
    const batch = (await call(
      `${permissionRoutes.rules}/batch`,
      "POST",
      JSON.stringify({
        rules: entries.map((tool) => ({
          list: { kind: PERMISSION_RULE_LIST.global },
          decision: PERMISSION_RULE_DECISION.allow,
          subject: { kind: PERMISSION_RULE_SUBJECT.tool, tool: tool.name }
        }))
      })
    )) as { readonly skipped: ReadonlyArray<number> }
    for (const index of batch.skipped) {
      const tool = entries[index]
      if (tool === undefined) continue
      if (settings.tools !== undefined)
        throw new SettingsError(`Tool always asks the owner: ${tool.name}`)
      toolsWithoutRule.push(tool.name)
    }
  }
  const subAgentLimits: IntelligenceSettingsPatch = (() => {
    if (offered !== undefined && !offered.has("spawn_agent"))
      return [
        { kind: INTELLIGENCE_SETTINGS_CHANGE.maxAgentDepth, value: 1 },
        { kind: INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentAgents, value: 1 }
      ]
    return [
      {
        kind: INTELLIGENCE_SETTINGS_CHANGE.maxAgentDepth,
        value: settings.subAgents?.maxDepth ?? DEFAULT_INTELLIGENCE_SETTINGS.maxAgentDepth
      },
      {
        kind: INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentAgents,
        value:
          settings.subAgents?.maxConcurrent ?? DEFAULT_INTELLIGENCE_SETTINGS.maxConcurrentAgents
      }
    ]
  })()
  if (subAgentLimits.length > 0)
    await call(
      "/settings/intelligence",
      "PATCH",
      intelligenceSettingsRequests.update(subAgentLimits)
    )

  if (settings.workspace !== undefined) {
    const allowed = await rule(PERMISSION_RULE_DECISION.allow, {
      kind: PERMISSION_RULE_SUBJECT.path,
      path: settings.workspace,
      access: PERMISSION_PATH_ACCESS.change
    })
    if (!allowed && (settings.approvalMode === undefined || !skipsCards(settings.approvalMode)))
      throw new SettingsError(`The server refused the work folder: ${settings.workspace}`)
  }

  return {
    offeredTools: offered === undefined ? undefined : [...offered],
    toolsWithoutRule,
    mcpServers: mcpServers.map((s) => s.name)
  }
}

export interface StartedServer {
  readonly url: URL
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>
  readonly stop: () => Promise<void>
}

export type StartServer<Server extends StartedServer> = (
  options: HostedServerOptions & { readonly localAccess: LocalAccess }
) => Promise<Server>

export interface ConfiguredServer<Server extends StartedServer = StartedServer> {
  readonly server: Server
  readonly dataDirectory: string
  readonly startedOn: {
    readonly provider: string
    readonly model: string
    readonly contextWindow: number
  }
  readonly request: ServerRequest
  readonly applied: AppliedSettings
  readonly accessFile: string
  readonly usageFile: string
  readonly stop: () => Promise<void>
}

const chatModelOf = (host: ModelHost | undefined) => {
  const id = host?.defaults.chatModelId ?? undefined
  const model = host?.models.find((entry) => entry.id === id)
  if (model === undefined) throw new Error("The model list names no chat model")
  return { provider: model.provider.id, model: model.id, contextWindow: model.context.hardLimit }
}

export const startConfigured = async <Server extends StartedServer>(
  settings: Settings,
  start: StartServer<Server>,
  env: NodeJS.ProcessEnv = process.env
): Promise<ConfiguredServer<Server>> => {
  const dataDirectory = resolve(settings.dataDirectory)
  if (dataDirectory === ownerDataDirectory())
    throw new SettingsError(
      "dataDirectory is the owner's own Arden folder; a configured server needs its own"
    )
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 })
  const databasePath = join(settings.dataDirectory, "arden.db")
  const usageFile = join(dataDirectory, "usage.json")
  const route = await modelsFor(settings, { env, fetch: globalThis.fetch })
  const startedOn = chatModelOf(await route.modelHost)
  const models =
    route.provider === undefined
      ? route
      : {
          ...route,
          provider: meteredProvider(route.provider, {
            file: usageFile,
            maxModelRequests: settings.maxModelRequests,
            toolSearch: settings.toolSearch
          })
        }
  const token = () => randomBytes(32).toString("base64url")
  const owner = token()
  const toolProfile = toolProfileFromSettings(settings)
  const server = await start({
    port: settings.port ?? 0,
    databasePath,
    userFacing: settings.userFacing ?? false,
    ...(settings.automations === false
      ? { keepAutomationsAtStartup: new Set(settings.keepAutomations) }
      : {}),
    ...(toolProfile.kind === TOOL_PROFILE.all ? {} : { toolProfile }),
    ...(settings.maxSteps === undefined ? {} : { maxRunSteps: settings.maxSteps }),
    ...(settings.workspace === undefined ? {} : { workFolder: settings.workspace }),
    ...(settings.memory === undefined ? {} : { memory: settings.memory }),
    ...(settings.approvalMode === undefined ? {} : { approvalMode: settings.approvalMode }),
    ...(settings.skillRoots === undefined ? {} : { sharedSkillRoots: settings.skillRoots }),
    ...(settings.commandSandbox === undefined ? {} : { commandSandbox: settings.commandSandbox }),
    ...(settings.shell === undefined ? {} : { shell: settings.shell }),
    ...(settings.clockFile === undefined ? {} : { clockFile: settings.clockFile }),
    ...(settings.idleCompactionAfterMs === undefined
      ? {}
      : { idleCompactionAfterMs: settings.idleCompactionAfterMs }),
    ...(settings.reactionWakeDelayMs === undefined
      ? {}
      : { reactionWakeDelayMs: settings.reactionWakeDelayMs }),
    ...(settings.contextVmMode === undefined ? {} : { contextVmMode: settings.contextVmMode }),
    ...models,
    localAccess: {
      host: LOCAL_ACCESS_HOST.configured,
      capability: owner,
      rendererOrigin: "http://127.0.0.1",
      cliCapability: token(),
      phoneCapability: token()
    }
  }).catch((error: unknown) => {
    if (
      error instanceof Error &&
      error.name === "ServerError" &&
      "code" in error &&
      error.code === "invalid_options"
    ) {
      throw new SettingsError(error.message)
    }
    throw error
  })
  const accessFile = cliAccessPath(databasePath)
  const request: ServerRequest = (path, init) =>
    server.fetch(path, {
      ...init,
      headers: { ...(init?.headers as Record<string, string>), [LOCAL_CAPABILITY_HEADER]: owner }
    })
  try {
    const applied = await applySettings({ request, settings, env })
    await publishCliAccess(accessFile, {
      version: 1,
      serverUrl: server.url.href,
      capability: owner,
      pid: process.pid
    })
    return {
      server,
      dataDirectory,
      startedOn,
      request,
      applied,
      accessFile,
      usageFile,
      stop: async () => {
        await withdrawCliAccess(accessFile, owner).catch(() => undefined)
        await server.stop()
      }
    }
  } catch (cause) {
    await server.stop().catch(() => undefined)
    throw cause
  }
}

export const readyLine = (configured: ConfiguredServer): ConfiguredServerReady => ({
  type: "ready",
  url: configured.server.url.href,
  dataDirectory: configured.dataDirectory,
  accessFile: configured.accessFile,
  usageFile: configured.usageFile,
  offeredTools:
    configured.applied.offeredTools === undefined
      ? { kind: OFFERED_TOOLS.all }
      : { kind: OFFERED_TOOLS.listed, names: configured.applied.offeredTools },
  toolsWithoutRule: configured.applied.toolsWithoutRule,
  mcpServers: configured.applied.mcpServers,
  ...configured.startedOn
})
