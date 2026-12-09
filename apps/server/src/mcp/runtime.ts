import {
  MCP_AUTH,
  MCP_CONNECTION_STATUS,
  MCP_SIGN_IN_PROMPT,
  MCP_TRANSPORT,
  type McpEvent,
  type McpServer as PublicMcpServer,
  type McpTransportKind
} from "@arden-hq/protocol/mcp"
import { errorMessage } from "@arden-hq/std/errors"
import { backoffDelayMs } from "@arden-hq/std/retry"
import { after, type Timer } from "@arden-hq/std/timer"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js"
import { Effect } from "effect"

import { VaultError } from "../credentials/vault.js"
import { STORE_REASON } from "../persistence/errors.js"
import type { McpStore, McpStoreError, McpStoredServer } from "../persistence/mcp/store.js"
import { listMcpTools, type McpToolBinding } from "./catalog.js"
import { McpChannel } from "./channel.js"
import { closeMcpClient, connectMcpClient, makeMcpClient, type ClosableClient } from "./client.js"
import {
  classifyMcpStartFailure,
  MCP_FAILURE_REASON,
  McpConnectionError,
  mcpError,
  mcpFailureSentence,
  type McpFailureDetail,
  type McpFailureReason,
  type McpOperation
} from "./errors.js"
import { listMcpEvents } from "./events/subscriptions.js"
import { McpCredentialUnavailable, type McpTokenAuth } from "./github-connection.js"
import { usesPresetToken } from "./presets.js"
import { publicServer } from "./public-server.js"
import type { KeyedSerialQueue } from "./serial.js"
import {
  assertMcpSignInSetUp,
  makeMcpTransport,
  mcpOAuthVaultTarget,
  mcpServiceTitle,
  mcpSignInNotSetUpDetail,
  McpStdioTransport,
  type McpOwnedTransport
} from "./transport.js"
import {
  clearMcpOAuthCredentials,
  MCP_CREDENTIALS_UNREADABLE,
  McpSignInNotSetUp,
  readMcpOAuthAccountIdentity,
  type McpOAuthVault,
  type McpServerSecrets
} from "./vault.js"

export type McpConnectPhase =
  | typeof MCP_CONNECTION_STATUS.starting
  | typeof MCP_CONNECTION_STATUS.reconnecting

const MAX_RECONNECT_ATTEMPTS = 3
const TRANSIENT: ReadonlySet<McpFailureReason> = new Set(["exited_early", "timeout", "crashed"])

const mcpConnectBudgetMs = ({
  transport,
  firstStart
}: {
  readonly transport: McpTransportKind
  readonly firstStart: boolean
}): number => {
  if (transport === MCP_TRANSPORT.http) return 15_000
  return firstStart ? 60_000 : 30_000
}

const reconnectDelayMs = (attempt: number): number =>
  backoffDelayMs({ initialMs: 1_000, maxMs: Infinity }, attempt)

const canReconnect = (attempt: number): boolean => attempt <= MAX_RECONNECT_ATTEMPTS

const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET"
])

const isTransientHttpFailure = (cause: unknown): boolean => {
  const status = httpStatusCode(cause)
  if (status !== undefined) return status === 408 || status === 429 || status >= 500
  if (cause instanceof Error) {
    if (cause.name === "AbortError" || cause.name === "TimeoutError") return true
    if (
      cause.message.includes("fetch failed") ||
      cause.message.includes("timed out") ||
      cause.message.includes("Request timed out") ||
      cause.message.includes("Connection closed")
    )
      return true
    const nested = cause.cause
    if (typeof nested === "object" && nested !== null && "code" in nested) {
      const code = nested.code
      if (typeof code === "string" && TRANSIENT_NETWORK_CODES.has(code)) return true
    }
  }
  return false
}

export const nextConnectRetryMs = ({
  phase,
  attempt,
  reason,
  needsAuth,
  transientHttp = false
}: {
  readonly phase: McpConnectPhase
  readonly attempt: number
  readonly reason: McpFailureReason | undefined
  readonly needsAuth: boolean
  readonly transientHttp?: boolean
}): number | undefined => {
  if (needsAuth || (reason !== undefined && !TRANSIENT.has(reason))) return undefined
  if (phase === MCP_CONNECTION_STATUS.starting) {
    if (reason !== undefined) return attempt === 0 ? 1_000 : undefined
    if (transientHttp) return attempt < 2 ? reconnectDelayMs(attempt + 1) : undefined
    return undefined
  }
  return attempt < MAX_RECONNECT_ATTEMPTS ? reconnectDelayMs(attempt + 1) : undefined
}

type RuntimeStatus = PublicMcpServer["status"]

export interface RuntimeEntry {
  readonly config: McpStoredServer
  readonly generation: number
  readonly status: RuntimeStatus
  readonly detail: string | null
  readonly diagnostics?: string
  readonly client?: Client
  readonly transport?: McpOwnedTransport
  readonly channel?: McpChannel
  readonly tools: ReadonlyArray<McpToolBinding>
  readonly events: ReadonlyArray<McpEvent>
  readonly retryAttempt: number
  readonly retryTimer?: Timer
}
export interface McpLiveEvents {
  readonly client: Client
  readonly channel: McpChannel
  readonly events: ReadonlyArray<McpEvent>
}
interface ConnectOptions {
  readonly status?: "starting" | "reconnecting"
  readonly retryAttempt?: number
  readonly refreshPath?: boolean
}
export interface BundledMcpServer {
  readonly name: string
  readonly title: string
  readonly command: string
  readonly args: ReadonlyArray<string>
}

export interface McpRuntime {
  readonly get: (name: string) => RuntimeEntry | undefined
  readonly liveEvents: (name: string) => McpLiveEvents | undefined
  readonly has: (name: string) => boolean
  readonly isBundled: (name: string) => boolean
  readonly names: () => ReadonlyArray<string>
  readonly requireRuntime: (name: string, operation: McpOperation) => RuntimeEntry
  readonly snapshotOne: (entry: RuntimeEntry) => PublicMcpServer
  readonly snapshot: () => ReadonlyArray<PublicMcpServer>
  readonly bindings: () => ReadonlyArray<McpToolBinding>
  readonly runBindings: () => ReadonlyArray<McpToolBinding>
  readonly reset: (config: McpStoredServer, status: RuntimeStatus) => RuntimeEntry
  readonly onConnected: (listener: (config: McpStoredServer) => void) => () => void
  readonly onChanged: (listener: (name: string) => void) => () => void
  readonly start: (config: McpStoredServer) => RuntimeEntry
  readonly startBundled: (server: BundledMcpServer) => RuntimeEntry
  readonly updateBundledArgs: (name: string, args: ReadonlyArray<string>) => void
  readonly notifyChanged: (name: string) => void
  readonly forget: (name: string) => void
  readonly interruptConnection: (name: string) => void
  readonly replaceCredentialIdentity: (config: McpStoredServer, op: McpOperation) => Promise<void>
  readonly clearOAuth: (config: McpStoredServer) => Promise<void>
  readonly refreshAccountIdentity: (config: McpStoredServer) => Promise<void>
  readonly connectNow: (config: McpStoredServer, input?: ConnectOptions) => Promise<RuntimeEntry>
  readonly connect: (config: McpStoredServer, options?: ConnectOptions) => Promise<RuntimeEntry>
  readonly reconnectPresetSiblings: (source: McpStoredServer) => void
  readonly shutdown: () => Promise<void>
}

class McpToolNameCollision extends Error {
  constructor(holder: string, fullName: string) {
    super(`MCP tool name collision with server ${holder}: ${fullName}`)
  }
}

export const storeFailure = (operation: McpOperation, cause: McpStoreError): McpConnectionError => {
  const reason =
    cause.reason === STORE_REASON.conflict ||
    cause.reason === STORE_REASON.not_found ||
    cause.reason === STORE_REASON.invalid
      ? cause.reason
      : "storage"
  return mcpError(operation, reason, cause.message, cause)
}

export const cancelRetry = (entry: RuntimeEntry): void => entry.retryTimer?.cancel()

export const resolveMcpCall = (
  current: Pick<RuntimeEntry, "status" | "client" | "tools"> | undefined,
  input: { readonly serverName: string; readonly remoteName: string; readonly contract: string }
): { readonly client: Client; readonly binding: McpToolBinding } => {
  if (current?.status === MCP_CONNECTION_STATUS.needsAuth)
    throw mcpError("call", "auth_required", MCP_SIGN_IN_PROMPT)
  if (current?.status !== MCP_CONNECTION_STATUS.connected || current.client === undefined)
    throw mcpError("call", "unavailable", `${input.serverName} is not connected.`)
  const binding = current.tools.find((tool) => tool.remoteName === input.remoteName)
  if (binding === undefined)
    throw mcpError(
      "call",
      "unavailable",
      `${input.serverName} no longer has the tool ${input.remoteName}.`
    )
  if (binding.contract !== input.contract)
    throw mcpError(
      "call",
      "unavailable",
      `The ${input.serverName} tool ${input.remoteName} changed. Use it again after the tool list updates.`
    )
  return { client: current.client, binding }
}

const sameMcpTools = (
  left: ReadonlyArray<McpToolBinding>,
  right: ReadonlyArray<McpToolBinding>
): boolean => {
  if (left.length !== right.length) return false
  const known = new Map(left.map((t) => [t.remoteName, t]))
  return right.every((t) => {
    const b = known.get(t.remoteName)
    return (
      b !== undefined &&
      b.contract === t.contract &&
      b.outputContract === t.outputContract &&
      b.executionIdentity === t.executionIdentity &&
      b.title === t.title &&
      b.description === t.description
    )
  })
}

const publicFailure = (status: RuntimeStatus): string | null => {
  if (status === MCP_CONNECTION_STATUS.needsAuth) return MCP_SIGN_IN_PROMPT
  if (status === MCP_CONNECTION_STATUS.failed) return "Couldn’t connect. Try again in a moment."
  return null
}
const usesOAuth = (config: McpStoredServer): boolean =>
  config.transport.type === MCP_TRANSPORT.http && config.transport.auth === MCP_AUTH.oauth
const isConnected = (entry: RuntimeEntry | undefined): boolean =>
  entry?.status === MCP_CONNECTION_STATUS.connected
const httpStatusCode = (cause: unknown): number | undefined =>
  cause instanceof Error && "code" in cause && typeof cause.code === "number"
    ? cause.code
    : undefined

const notify = <A>(listeners: Iterable<(value: A) => void>, value: A): void => {
  for (const listener of listeners) {
    try {
      listener(value)
    } catch {}
  }
}

const fatalConnectFailure = (
  cause: unknown,
  config: McpStoredServer,
  local: McpFailureDetail | undefined
) => {
  if (cause instanceof McpCredentialUnavailable)
    return { kind: "credential_unavailable", detail: cause.detail } as const
  if (cause instanceof McpToolNameCollision)
    return { kind: "tool_name_collision", detail: cause.message } as const
  if (
    local?.reason === MCP_FAILURE_REASON.commandNotFound ||
    local?.reason === MCP_FAILURE_REASON.notExecutable ||
    local?.reason === MCP_FAILURE_REASON.badFolder
  )
    return { kind: "unrunnable_program", detail: mcpFailureSentence(local) } as const
  if (cause instanceof McpSignInNotSetUp)
    return { kind: "sign_in_not_set_up", detail: mcpSignInNotSetUpDetail(config) } as const
  if (cause instanceof VaultError)
    return { kind: "vault_unreadable", detail: MCP_CREDENTIALS_UNREADABLE } as const
  return undefined
}

const emptyEntry = (
  config: McpStoredServer,
  generation: number,
  status: RuntimeStatus,
  retryAttempt: number,
  extra: Partial<RuntimeEntry> = {}
): RuntimeEntry => ({
  config,
  generation,
  status,
  detail: null,
  tools: [],
  events: [],
  retryAttempt,
  ...extra
})

export const makeMcpRuntime = ({
  store,
  vault,
  credentials,
  operations,
  secrets,
  tokenAuth
}: {
  readonly store: McpStore["Service"]
  readonly vault: McpOAuthVault | undefined
  readonly credentials: KeyedSerialQueue
  readonly operations: KeyedSerialQueue
  readonly secrets: McpServerSecrets
  readonly tokenAuth: McpTokenAuth
}): McpRuntime => {
  const runtimes = new Map<string, RuntimeEntry>()
  const bundledTitles = new Map<string, string>()
  const connectedListeners = new Set<(config: McpStoredServer) => void>()
  const changeListeners = new Set<(name: string) => void>()
  const accountIdentities = new Map<string, string | null>()
  const lastConnectedTools = new Map<string, ReadonlyArray<McpToolBinding>>()
  const startedConfigs = new WeakSet<McpStoredServer>()
  let nextGeneration = 1
  let shuttingDown = false

  const snapshotOne = (entry: RuntimeEntry): PublicMcpServer =>
    publicServer(entry, accountIdentities.get(entry.config.name) ?? null)

  const requireRuntime = (name: string, operation: McpOperation): RuntimeEntry => {
    const entry = runtimes.get(name)
    if (entry === undefined) throw mcpError(operation, "not_found", "MCP server was not found")
    return entry
  }

  const publish = (entry: RuntimeEntry): RuntimeEntry => {
    const previous = runtimes.get(entry.config.name)
    runtimes.set(entry.config.name, entry)
    if (
      previous === undefined ||
      JSON.stringify(snapshotOne(previous)) !== JSON.stringify(snapshotOne(entry))
    )
      notify(changeListeners, entry.config.name)
    if (isConnected(entry)) lastConnectedTools.set(entry.config.name, entry.tools)
    else if (entry.status !== MCP_CONNECTION_STATUS.reconnecting)
      lastConnectedTools.delete(entry.config.name)
    return entry
  }

  const assertToolNamesUnclaimed = (
    serverName: string,
    tools: ReadonlyArray<McpToolBinding>
  ): void => {
    const bound = new Map(
      [...runtimes.values()].flatMap((e) =>
        e.tools.map((t) => [t.fullName, e.config.name] as const)
      )
    )
    for (const tool of tools) {
      const holder = bound.get(tool.fullName)
      if (holder !== undefined && holder !== serverName)
        throw new McpToolNameCollision(holder, tool.fullName)
    }
  }

  const interruptConnection = (name: string): void => {
    const current = runtimes.get(name)
    if (current === undefined) return
    cancelRetry(current)
    void closeMcpClient(current)
  }

  const replaceCredentialIdentity = async (
    config: McpStoredServer,
    operation: McpOperation
  ): Promise<void> => {
    const key = mcpOAuthVaultTarget(config).credentialKey
    const affected = [...runtimes.values()]
      .filter((e) => usesOAuth(e.config) && mcpOAuthVaultTarget(e.config).credentialKey === key)
      .map((e) => e.config.name)
    await Effect.runPromise(
      store.invalidatePermissions(affected).pipe(Effect.mapError((c) => storeFailure(operation, c)))
    )
  }

  const clearOAuth = async (config: McpStoredServer): Promise<void> => {
    if (!usesOAuth(config)) return
    const target = mcpOAuthVaultTarget(config)
    await credentials.run(`${target.credentialKey}:refresh`, () =>
      credentials.run(target.credentialKey, () => clearMcpOAuthCredentials(vault, target))
    )
    accountIdentities.set(config.name, null)
  }

  const refreshAccountIdentity = async (config: McpStoredServer): Promise<void> => {
    if (usesPresetToken(config)) return
    accountIdentities.set(
      config.name,
      usesOAuth(config)
        ? await readMcpOAuthAccountIdentity(vault, mcpOAuthVaultTarget(config)).catch(() => null)
        : null
    )
  }

  const latestConfig = (fallback: McpStoredServer): McpStoredServer => {
    if (!bundledTitles.has(fallback.name)) return fallback
    return runtimes.get(fallback.name)?.config ?? fallback
  }

  const reconnectAfterLoss = (active: RuntimeEntry): void => {
    const config = latestConfig(active.config)
    const attempt = active.retryAttempt + 1
    if (!canReconnect(attempt)) {
      const local = active.transport instanceof McpStdioTransport ? active.transport : undefined
      const diagnostics = local?.stderrTail()
      publish(
        emptyEntry(config, active.generation, "failed", attempt, {
          detail:
            local === undefined
              ? publicFailure("failed")
              : mcpFailureSentence({ reason: "crashed", stderr: diagnostics }),
          ...(diagnostics === undefined ? {} : { diagnostics })
        })
      )
      return
    }
    const retryTimer = after(reconnectDelayMs(attempt), () => {
      void connect(latestConfig(config), { status: "reconnecting", retryAttempt: attempt }).catch(
        () => undefined
      )
    })
    publish(emptyEntry(config, active.generation, "reconnecting", attempt, { retryTimer }))
  }

  const superseded = (name: string, generation: number): RuntimeEntry | undefined => {
    const current = runtimes.get(name)
    if (current?.generation === generation) return undefined
    if (current === undefined)
      throw mcpError("reconnect", "not_found", "MCP server was removed while connecting")
    return current
  }

  const connectNow = async (
    initialConfig: McpStoredServer,
    { status = "starting", retryAttempt = 0, refreshPath = false }: ConnectOptions = {}
  ): Promise<RuntimeEntry> => {
    let config = latestConfig(initialConfig)
    if (shuttingDown) return requireRuntime(config.name, "reconnect")
    const previous = runtimes.get(config.name)
    previous?.retryTimer?.cancel()
    const generation = nextGeneration++
    publish(emptyEntry(config, generation, config.enabled ? status : "disabled", retryAttempt))
    await closeMcpClient(previous)
    config = latestConfig(config)
    if (!config.enabled) return requireRuntime(config.name, "reconnect")

    let authorizationUrl: URL | undefined
    let closable: ClosableClient = {}
    try {
      await assertMcpSignInSetUp(config, vault)
      const tokenIdentity = usesPresetToken(config) ? await tokenAuth.identify() : undefined
      const transportSecrets = await secrets.read(config)
      config = latestConfig(config)
      const channel = new McpChannel(config.transport.type)
      const transport = await makeMcpTransport(config, {
        ...(vault === undefined ? {} : { vault }),
        credentials,
        onAuthorization: (url) => {
          authorizationUrl = url
        },
        beforeIdentityReplacement: () => replaceCredentialIdentity(config, "oauth"),
        transportSecrets,
        refreshPath,
        presetHeaders: tokenAuth.headers,
        wrapFetch: (fetch) => channel.wrapFetch(fetch)
      })
      channel.attach(transport)
      const client = makeMcpClient()
      closable = { client, transport }
      config = latestConfig(config)
      publish(emptyEntry(config, generation, status, retryAttempt, { client, transport, channel }))
      await connectMcpClient(
        client,
        channel,
        mcpConnectBudgetMs({
          transport: config.transport.type,
          firstStart: !startedConfigs.has(config)
        })
      )
      startedConfigs.add(config)
      const bundledTitle = bundledTitles.get(config.name)
      const catalogOptions = {
        serverName: config.name,
        serverTitle: bundledTitle ?? mcpServiceTitle(config),
        ...(bundledTitle === undefined ? {} : { bundled: true })
      }
      const tools = await listMcpTools(client, catalogOptions)
      const events = channel.offersEvents
        ? await listMcpEvents(channel).catch((cause: unknown) => {
            Effect.runSync(
              Effect.logWarning("MCP server's events could not be listed", {
                server: config.name,
                cause: errorMessage(cause)
              })
            )
            return []
          })
        : []
      if (tokenIdentity === undefined) await refreshAccountIdentity(config)
      else accountIdentities.set(config.name, tokenIdentity)
      const replaced = superseded(config.name, generation)
      if (replaced !== undefined) {
        await closeMcpClient({ client, transport })
        return replaced
      }
      config = latestConfig(config)
      assertToolNamesUnclaimed(config.name, tools)
      const connected = publish(
        emptyEntry(config, generation, "connected", 0, {
          client,
          transport,
          channel,
          tools,
          events
        })
      )
      notify(connectedListeners, config)
      let refreshRequest = 0
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        const request = ++refreshRequest
        void listMcpTools(client, catalogOptions)
          .then((refreshed) => {
            const latest = runtimes.get(config.name)
            if (request !== refreshRequest || latest?.client !== client) return
            assertToolNamesUnclaimed(config.name, refreshed)
            if (!sameMcpTools(latest.tools, refreshed)) publish({ ...latest, tools: refreshed })
          })
          .catch((cause: unknown) => {
            const latest = runtimes.get(config.name)
            if (request !== refreshRequest || latest?.client !== client) return
            void closeMcpClient(latest).then(() => {
              const active = runtimes.get(config.name)
              if (active?.generation !== latest.generation) return
              if (cause instanceof McpToolNameCollision) {
                publish(
                  emptyEntry(active.config, active.generation, "failed", active.retryAttempt, {
                    detail: cause.message
                  })
                )
                return
              }
              reconnectAfterLoss(active)
            })
          })
      })
      client.onclose = () => {
        const active = runtimes.get(config.name)
        if (active?.client === client) reconnectAfterLoss(active)
      }
      return connected
    } catch (cause) {
      const stdio = closable.transport instanceof McpStdioTransport ? closable.transport : undefined
      const local =
        config.transport.type === MCP_TRANSPORT.stdio
          ? classifyMcpStartFailure({
              cause,
              executable: stdio?.executable,
              exited: stdio?.exited ?? false,
              stderr: stdio?.stderrTail()
            })
          : undefined
      const diagnostics = stdio?.diagnostics(cause)
      const diag = diagnostics === undefined ? {} : { diagnostics }
      await closeMcpClient(closable)
      const replaced = superseded(config.name, generation)
      if (replaced !== undefined) return replaced
      config = latestConfig(config)
      const fatal = fatalConnectFailure(cause, config, local)
      if (fatal !== undefined) {
        if (fatal.kind === "credential_unavailable") accountIdentities.set(config.name, null)
        return publish(
          emptyEntry(config, generation, "failed", retryAttempt, {
            detail: fatal.detail,
            ...(fatal.kind === "unrunnable_program" ? diag : {})
          })
        )
      }
      const needsAuth =
        cause instanceof UnauthorizedError ||
        authorizationUrl !== undefined ||
        httpStatusCode(cause) === 401
      const retryMs = nextConnectRetryMs({
        phase: status,
        attempt: retryAttempt,
        reason: local?.reason,
        needsAuth,
        transientHttp: config.transport.type === MCP_TRANSPORT.http && isTransientHttpFailure(cause)
      })
      if (retryMs !== undefined) {
        const nextAttempt = retryAttempt + 1
        Effect.runSync(
          Effect.logWarning("MCP server connect failed, retrying").pipe(
            Effect.annotateLogs({
              server: config.name,
              attempt: nextAttempt,
              retryMs,
              cause: errorMessage(cause)
            })
          )
        )
        const retryTimer = after(retryMs, () => {
          void connect(latestConfig(config), { status, retryAttempt: nextAttempt }).catch(
            () => undefined
          )
        })
        return publish(emptyEntry(config, generation, status, nextAttempt, { ...diag, retryTimer }))
      }
      if (!needsAuth && local === undefined) {
        Effect.runSync(
          Effect.logWarning("MCP server did not connect").pipe(
            Effect.annotateLogs({ server: config.name, cause: errorMessage(cause) })
          )
        )
      }
      const nextStatus: RuntimeStatus = needsAuth ? "needs_auth" : "failed"
      return publish(
        emptyEntry(config, generation, nextStatus, retryAttempt, {
          detail: local === undefined ? publicFailure(nextStatus) : mcpFailureSentence(local),
          ...diag
        })
      )
    }
  }

  const connect = (config: McpStoredServer, options: ConnectOptions = {}): Promise<RuntimeEntry> =>
    operations.run(config.name, () => {
      const current = runtimes.get(config.name)
      if (current === undefined)
        throw mcpError("reconnect", "not_found", "MCP server was removed before connecting")
      const isBundledServer = bundledTitles.has(config.name)
      if ((!isBundledServer && current.config !== config) || !current.config.enabled) {
        return Promise.resolve(current)
      }
      return connectNow(isBundledServer ? current.config : config, options)
    })

  const reset = (config: McpStoredServer, status: RuntimeStatus): RuntimeEntry =>
    publish(emptyEntry(config, nextGeneration++, status, 0, { detail: publicFailure(status) }))

  return {
    get: (name) => runtimes.get(name),
    liveEvents: (name) => {
      const entry = runtimes.get(name)
      return entry !== undefined &&
        isConnected(entry) &&
        entry.client !== undefined &&
        entry.channel !== undefined
        ? { client: entry.client, channel: entry.channel, events: entry.events }
        : undefined
    },
    has: (name) => runtimes.has(name),
    isBundled: (name) => bundledTitles.has(name),
    names: () => [...runtimes.keys()].filter((name) => !bundledTitles.has(name)),
    requireRuntime,
    snapshotOne,
    snapshot: () =>
      [...runtimes.values()]
        .filter((entry) => !bundledTitles.has(entry.config.name))
        .sort((a, b) => a.config.name.localeCompare(b.config.name))
        .map(snapshotOne),
    bindings: () => [...runtimes.values()].filter(isConnected).flatMap((e) => e.tools),
    runBindings: () =>
      [...runtimes.values()].flatMap((entry) => {
        if (isConnected(entry)) return entry.tools
        if (entry.status === MCP_CONNECTION_STATUS.reconnecting)
          return lastConnectedTools.get(entry.config.name) ?? []
        return []
      }),
    reset,
    onConnected: (listener) => {
      connectedListeners.add(listener)
      return () => connectedListeners.delete(listener)
    },
    onChanged: (listener) => {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    start: (config) => {
      const entry = reset(config, config.enabled ? "starting" : "disabled")
      if (config.enabled) void connect(config).catch(() => undefined)
      return entry
    },
    startBundled: (server) => {
      bundledTitles.set(server.name, server.title)
      const config: McpStoredServer = {
        name: server.name,
        presetId: null,
        enabled: true,
        transport: {
          type: MCP_TRANSPORT.stdio,
          command: server.command,
          args: server.args,
          environmentKeys: [],
          cwd: null
        }
      }
      const entry = reset(config, "starting")
      void connect(config).catch(() => undefined)
      return entry
    },
    updateBundledArgs: (name, args) => {
      const current = runtimes.get(name)
      if (current === undefined || current.config.transport.type !== MCP_TRANSPORT.stdio) return
      const nextConfig: McpStoredServer = {
        ...current.config,
        transport: { ...current.config.transport, args }
      }
      runtimes.set(name, { ...current, config: nextConfig })
    },
    notifyChanged: (name) => {
      notify(changeListeners, name)
    },
    forget: (name) => {
      runtimes.delete(name)
      lastConnectedTools.delete(name)
      accountIdentities.delete(name)
      notify(changeListeners, name)
    },
    interruptConnection,
    replaceCredentialIdentity,
    clearOAuth,
    refreshAccountIdentity,
    connectNow,
    connect,
    reconnectPresetSiblings: (source) => {
      if (source.presetId === null) return
      for (const entry of runtimes.values()) {
        if (
          entry.config.name === source.name ||
          !entry.config.enabled ||
          entry.config.presetId !== source.presetId
        )
          continue
        interruptConnection(entry.config.name)
        void connect(entry.config).catch(() => undefined)
      }
    },
    shutdown: async () => {
      shuttingDown = true
      await Promise.all(
        [...runtimes.values()].map((entry) => {
          entry.retryTimer?.cancel()
          return closeMcpClient(entry)
        })
      )
    }
  }
}
