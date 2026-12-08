import type {
  AppleAppModes,
  AppleAppModesUpdate,
  AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps"
import { APPLE_APP_MODE } from "@arden-hq/protocol/apple-apps"
import type {
  McpCreateServerRequestSchema,
  McpUpdateServerRequestSchema
} from "@arden-hq/protocol/effect/mcp"
import {
  MCP_AUTH,
  MCP_CONNECTION_STATUS,
  MCP_OAUTH_START,
  MCP_PRESET_ID,
  MCP_TRANSPORT,
  mcpOAuthClientReferences,
  type GitHubConnectionState,
  type GitHubConnectRequest,
  type McpPresetId,
  type McpServer as PublicMcpServer
} from "@arden-hq/protocol/mcp"
import { SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { PLATFORM } from "@arden-hq/std/process"
import { WEB_PROTOCOL } from "@arden-hq/std/url"
import { auth } from "@modelcontextprotocol/sdk/client/auth.js"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { ErrorCode, McpError, type CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Context, Effect, Layer, Scope, Semaphore } from "effect"

import { VAULT_ERROR_REASON, VaultError } from "../credentials/vault.js"
import { AppleAppsStore, type AppleAppsStoreError } from "../persistence/apple-apps/store.js"
import { ConnectionItemStore } from "../persistence/connections/store.js"
import { McpStore, McpStoreError, type McpStoredServer } from "../persistence/mcp/store.js"
import {
  allowsAppleBinding,
  allowsAppleTool,
  APPLE_APPS_SERVER_NAME,
  APPLE_APPS_SET_MODES_METHOD,
  appleAppForTool,
  appleAppsLaunchArgs,
  appleToolDisallowedMessage,
  makeAppleAppsStatusProbe,
  type AppleAppsStatusProbe
} from "./apple-apps.js"
import type { McpToolBinding } from "./catalog.js"
import { callMcpTool, closeMcpClient, type McpToolCall } from "./client.js"
import { McpConnectionError, mcpError, type McpErrorReason, type McpOperation } from "./errors.js"
import { makeMcpEventSubscriptions, McpEvents } from "./events/subscriptions.js"
import { GitHubTokenRejected, makeGitHubConnection } from "./github-connection.js"
import { isAuthorized, McpOAuthCallbacks, McpOAuthProvider } from "./oauth.js"
import { readPresetOAuthToken } from "./preset-token.js"
import { MCP_PRESETS, mcpPresetTransportAuth } from "./presets.js"
import {
  cancelRetry,
  makeMcpRuntime,
  resolveMcpCall,
  storeFailure,
  type BundledMcpServer,
  type RuntimeEntry
} from "./runtime.js"
import { KeyedSerialQueue } from "./serial.js"
import {
  assertMcpSignInSetUp,
  createSameOriginFetch,
  mcpOAuthLoopbackHost,
  mcpOAuthVaultTarget,
  mcpServiceTitle,
  mcpSignInNotSetUpDetail,
  mcpStaticOAuth
} from "./transport.js"
import {
  clearMcpOAuthCredentials,
  makeMcpServerSecrets,
  MCP_CREDENTIALS_UNREADABLE,
  McpSignInNotSetUp,
  resolveMcpOAuthClient,
  type McpOAuthVault
} from "./vault.js"

const TRUSTED_GITHUB_HOSTS = new Set(["github.com", "api.githubcopilot.com"])
const GITHUB_WEB_ORIGIN = `${WEB_PROTOCOL.https}//github.com`
const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp"
const GITHUB_RESOURCE_METADATA_URL = new URL(
  "https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp"
)
const GITHUB_TARGET = { credentialKey: "preset:github", binding: "preset:github" }

export interface GitHubOAuth {
  readonly cancel: () => void
  readonly hasGrant: () => Promise<boolean>
  readonly token: () => Promise<string | undefined>
  readonly clear: () => Promise<void>
  readonly start: (input: {
    readonly beforeCommit: () => Promise<void>
    readonly onConnected: () => Promise<void>
    readonly onFailure: () => Promise<void>
  }) => Promise<string>
}

export const makeGitHubOAuth = ({
  vault,
  credentials,
  callbacks,
  operations,
  fetch = createSameOriginFetch()
}: {
  readonly vault: McpOAuthVault | undefined
  readonly credentials: KeyedSerialQueue
  readonly callbacks: Pick<McpOAuthCallbacks, "start" | "register" | "cancel">
  readonly operations: KeyedSerialQueue
  readonly fetch?: FetchLike
}): GitHubOAuth => {
  let pending: { readonly controller: AbortController } | undefined
  const provider = (onAuthorization: (url: URL) => void, beforeCommit: () => Promise<void>) =>
    new McpOAuthProvider({
      target: GITHUB_TARGET,
      ...(vault === undefined ? {} : { vault }),
      credentials,
      staticOAuth: {
        credentialKey: GITHUB_TARGET.credentialKey,
        clientType: "confidential",
        expectedIssuer: "https://github.com/login/oauth",
        ...mcpOAuthClientReferences.github,
        scopes: ["offline_access"]
      },
      onAuthorization,
      beforeIdentityReplacement: beforeCommit
    })
  const trustedFetch =
    (signal?: AbortSignal): FetchLike =>
    (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.protocol !== WEB_PROTOCOL.https || !TRUSTED_GITHUB_HOSTS.has(url.hostname))
        throw new Error("GitHub sign-in advertised an untrusted endpoint")
      const timeout = AbortSignal.timeout(10_000)
      return fetch(input, {
        ...init,
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      })
    }
  const authOptions = (signal?: AbortSignal, authorizationCode?: string) => ({
    serverUrl: GITHUB_MCP_URL,
    resourceMetadataUrl: GITHUB_RESOURCE_METADATA_URL,
    scope: "offline_access",
    fetchFn: trustedFetch(signal),
    ...(authorizationCode === undefined ? {} : { authorizationCode })
  })
  const persistent = provider(
    () => undefined,
    async () => undefined
  )
  const cancel = (): void => {
    callbacks.cancel("github")
    pending?.controller.abort()
    pending = undefined
  }
  return {
    cancel,
    hasGrant: async () => (await persistent.tokens()) !== undefined,
    token: () =>
      credentials.run("github:refresh", async () => {
        const tokens = await persistent.tokens()
        if (tokens === undefined) return undefined
        if (tokens.expires_in === undefined || tokens.expires_in > 60) return tokens.access_token
        if (tokens.refresh_token === undefined) return undefined
        return isAuthorized(await auth(persistent, authOptions()))
          ? (await persistent.tokens())?.access_token
          : undefined
      }),
    clear: async () => {
      cancel()
      await credentials.run("github:refresh", () =>
        credentials.run(GITHUB_TARGET.credentialKey, () =>
          clearMcpOAuthCredentials(vault, GITHUB_TARGET)
        )
      )
    },
    start: async ({ beforeCommit, onConnected, onFailure }) => {
      await resolveMcpOAuthClient(vault, mcpOAuthClientReferences.github)
      await callbacks.start()
      cancel()
      const controller = new AbortController()
      let authorizationUrl: URL | undefined
      const interactive = provider((url) => {
        if (url.origin !== GITHUB_WEB_ORIGIN)
          throw new Error("GitHub sign-in has an untrusted destination")
        authorizationUrl = url
      }, beforeCommit)
      const request = { controller }
      pending = request
      try {
        await interactive.prepareInteractiveAuthorization()
        await auth(interactive, authOptions(controller.signal))
        if (authorizationUrl === undefined || pending !== request)
          throw new Error("GitHub sign-in could not start")
        callbacks.register(
          await interactive.state(),
          "github",
          (code) =>
            operations.run("github", async () => {
              if (pending !== request) return
              try {
                await auth(interactive, authOptions(controller.signal, code))
                if (pending !== request) return
                await credentials.run("github:refresh", () =>
                  interactive.commitInteractiveAuthorization()
                )
                pending = undefined
                await onConnected()
              } catch {
                if (pending !== request) return
                pending = undefined
                await onFailure()
              }
            }),
          () =>
            operations.run("github", async () => {
              if (pending !== request) return
              cancel()
              await onFailure()
            })
        )
        return authorizationUrl.toString()
      } catch (cause) {
        if (pending === request) cancel()
        throw cause
      }
    }
  }
}

type CreateInput = typeof McpCreateServerRequestSchema.Type
type UpdateInput = typeof McpUpdateServerRequestSchema.Type

export type McpAuthorizationStart =
  | {
      readonly name: string
      readonly status: typeof MCP_OAUTH_START.connected | typeof MCP_OAUTH_START.authorized
    }
  | {
      readonly name: string
      readonly status: typeof MCP_OAUTH_START.pending
      readonly authorization_url: string
    }

const STORAGE_UNAVAILABLE =
  "Arden’s secure storage isn’t available right now. Try again in a moment."
const notAnswering = (config: McpStoredServer): string =>
  `${mcpServiceTitle(config)} isn’t answering right now. Try again in a few minutes.`

const githubFailure = (fallback: string, cause: unknown): McpConnectionError => {
  if (cause instanceof McpConnectionError) return cause
  if (cause instanceof GitHubTokenRejected)
    return mcpError("github", "rejected", cause.detail, cause)
  if (cause instanceof VaultError)
    return mcpError("github", "unavailable", STORAGE_UNAVAILABLE, cause)
  return mcpError("github", "unavailable", `${fallback}. Try again in a moment.`, cause)
}

const vaultAwareFailure = (
  operation: "create" | "update",
  fallback: string,
  cause: unknown
): McpConnectionError => {
  if (cause instanceof McpConnectionError) return cause
  if (cause instanceof VaultError) {
    return cause.reason === VAULT_ERROR_REASON.invalid
      ? mcpError(operation, "invalid", cause.message, cause)
      : mcpError(operation, "unavailable", STORAGE_UNAVAILABLE, cause)
  }
  return mcpError(operation, "invalid", fallback, cause)
}

const oauthStartFailure = (
  cause: unknown,
  notSetUpDetail: string,
  fallback: string
): McpConnectionError => {
  if (cause instanceof McpConnectionError) return cause
  if (cause instanceof McpSignInNotSetUp)
    return mcpError("oauth", "not_set_up", notSetUpDetail, cause)
  if (cause instanceof VaultError)
    return mcpError("oauth", "unavailable", MCP_CREDENTIALS_UNREADABLE, cause)
  return mcpError("oauth", "unavailable", fallback, cause)
}

const runServerOperations = <A>(
  queue: KeyedSerialQueue,
  names: ReadonlyArray<string>,
  operation: () => Promise<A>
): Promise<A> => {
  const keys = [...new Set(names)].sort()
  const run = (index: number): Promise<A> =>
    keys[index] === undefined ? operation() : queue.run(keys[index], () => run(index + 1))
  return run(0)
}

export interface McpPresetAccessToken {
  readonly token: string
  readonly source: "token" | "oauth" | "app"
  readonly account: string | undefined
}

export class McpConnections extends Context.Service<
  McpConnections,
  {
    readonly snapshot: () => Effect.Effect<ReadonlyArray<PublicMcpServer>>
    readonly installPreset: (
      presetId: McpPresetId
    ) => Effect.Effect<ReadonlyArray<PublicMcpServer>, McpConnectionError>
    readonly create: (input: CreateInput) => Effect.Effect<PublicMcpServer, McpConnectionError>
    readonly update: (
      name: string,
      input: UpdateInput
    ) => Effect.Effect<PublicMcpServer, McpConnectionError>
    readonly setEnabled: (
      name: string,
      enabled: boolean
    ) => Effect.Effect<PublicMcpServer, McpConnectionError>
    readonly reconnect: (name: string) => Effect.Effect<PublicMcpServer, McpConnectionError>
    readonly remove: (name: string) => Effect.Effect<void, McpConnectionError>
    readonly startOAuth: (name: string) => Effect.Effect<McpAuthorizationStart, McpConnectionError>
    readonly bindings: () => ReadonlyArray<McpToolBinding>
    readonly runBindings: () => ReadonlyArray<McpToolBinding>
    readonly onConnected: (
      listener: (server: {
        readonly presetId: string | undefined
        readonly url: string | undefined
      }) => void
    ) => () => void
    readonly onChanged: (listener: (name: string) => void) => () => void
    readonly call: (input: McpToolCall) => Promise<CallToolResult>
    readonly presetAccessToken: (
      presetId: McpPresetId
    ) => Effect.Effect<McpPresetAccessToken | undefined, McpConnectionError>
    readonly github: {
      readonly state: () => Effect.Effect<GitHubConnectionState, McpConnectionError>
      readonly connect: (
        request: GitHubConnectRequest
      ) => Effect.Effect<GitHubConnectionState, McpConnectionError>
      readonly setReadOnly: (
        readOnly: boolean
      ) => Effect.Effect<GitHubConnectionState, McpConnectionError>
      readonly disconnect: () => Effect.Effect<GitHubConnectionState, McpConnectionError>
      readonly token: () => Effect.Effect<string | undefined, McpConnectionError>
    }
    readonly appleApps: {
      readonly modes: () => Effect.Effect<AppleAppModes, McpConnectionError>
      readonly state: (options?: {
        readonly refresh?: boolean
      }) => Effect.Effect<AppleAppsStateWire, McpConnectionError>
      readonly updateModes: (
        update: AppleAppModesUpdate
      ) => Effect.Effect<AppleAppsStateWire, McpConnectionError>
    }
  }
>()("@arden-hq/server/mcp/McpConnections") {}

const bundledNativeMcpServers = (modes: AppleAppModes): ReadonlyArray<BundledMcpServer> => {
  if (process.platform !== PLATFORM.darwin) return []
  const appleHelper = process.env["ARDEN_APPLE_APPS_HELPER"]
  if (appleHelper === undefined || appleHelper === "") return []
  return [
    {
      name: APPLE_APPS_SERVER_NAME,
      title: "Apple Apps",
      command: appleHelper,
      args: appleAppsLaunchArgs(modes)
    }
  ]
}

const appleAppsStoreFailure = (cause: AppleAppsStoreError): McpConnectionError =>
  mcpError("apple_apps", cause.reason, cause.message, cause)

export const mcpConnectionsLayer = (
  vault?: McpOAuthVault,
  options?: {
    readonly bundled?: ReadonlyArray<BundledMcpServer>
    readonly appleAppsStatusProbe?: AppleAppsStatusProbe
  }
): Layer.Layer<
  McpConnections | McpEvents,
  McpStoreError,
  McpStore | AppleAppsStore | ConnectionItemStore
> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const store = yield* McpStore
      const appleAppsStore = yield* AppleAppsStore
      const connectionItems = yield* ConnectionItemStore
      const scope = yield* Scope.Scope
      const configs = yield* store.list()
      let currentAppleModes = yield* appleAppsStore.modes().pipe(
        Effect.mapError(
          (cause) =>
            new McpStoreError({
              operation: "list",
              reason: "storage",
              message: cause.message,
              cause
            })
        )
      )
      const statusProbe = options?.appleAppsStatusProbe ?? makeAppleAppsStatusProbe()
      const operations = new KeyedSerialQueue()
      const credentials = new KeyedSerialQueue()
      const appleModeOps = new KeyedSerialQueue()
      const appleModeLock = yield* Semaphore.make(1)
      const secrets = makeMcpServerSecrets(vault)
      const callbacks = new McpOAuthCallbacks()
      const pendingOAuth = new Map<
        string,
        { readonly provider: McpOAuthProvider; readonly state: string }
      >()
      const githubOAuth = makeGitHubOAuth({ vault, credentials, operations, callbacks })
      const github = makeGitHubConnection({ vault, oauth: githubOAuth })
      const runtime = makeMcpRuntime({
        store,
        vault,
        credentials,
        operations,
        secrets,
        tokenAuth: github.auth
      })

      const runStore = <A>(operation: McpOperation, effect: Effect.Effect<A, McpStoreError>) =>
        Effect.runPromise(effect.pipe(Effect.mapError((cause) => storeFailure(operation, cause))))

      const tryMcp = <A>(
        operation: McpOperation,
        reason: McpErrorReason,
        fallback: string,
        fn: () => Promise<A>
      ) =>
        Effect.tryPromise({
          try: fn,
          catch: (cause) =>
            cause instanceof McpConnectionError
              ? cause
              : mcpError(operation, reason, fallback, cause)
        })

      const cancelAuth = (name: string): void => {
        callbacks.cancel(name)
        pendingOAuth.delete(name)
      }
      const interrupt = (name: string): void => {
        if (name === MCP_PRESET_ID.github) githubOAuth.cancel()
        runtime.interruptConnection(name)
      }

      const withServer = <A>(
        operation: McpOperation,
        reason: McpErrorReason,
        fallback: string,
        name: string,
        fn: (current: RuntimeEntry) => Promise<A>
      ) =>
        tryMcp(operation, reason, fallback, () => {
          if (runtime.isBundled(name))
            throw mcpError(operation, "invalid", "Built-in MCP servers cannot be modified")
          interrupt(name)
          return operations.run(name, () => fn(runtime.requireRuntime(name, operation)))
        })

      const startStandardOAuth = async (
        current: RuntimeEntry,
        url: string
      ): Promise<McpAuthorizationStart> => {
        const { name } = current.config
        await assertMcpSignInSetUp(current.config, vault)
        const staticOAuth = mcpStaticOAuth(current.config)
        const loopbackHost = mcpOAuthLoopbackHost(current.config)
        await callbacks.start(loopbackHost)
        cancelAuth(name)
        cancelRetry(current)
        const authorizationEntry = runtime.reset(current.config, "needs_auth")
        await closeMcpClient(current)

        let authorizationUrl: URL | undefined
        const provider = new McpOAuthProvider({
          target: mcpOAuthVaultTarget(current.config),
          ...(vault === undefined ? {} : { vault }),
          ...(staticOAuth === undefined ? {} : { staticOAuth }),
          loopbackHost,
          credentials,
          onAuthorization: (next) => {
            authorizationUrl = next
          },
          beforeIdentityReplacement: () =>
            runtime.replaceCredentialIdentity(current.config, "oauth")
        })
        await provider.prepareInteractiveAuthorization()
        const options = {
          serverUrl: url,
          ...(staticOAuth === undefined ? {} : { scope: staticOAuth.scopes.join(" ") }),
          fetchFn: createSameOriginFetch()
        }
        if (isAuthorized(await auth(provider, options))) {
          await provider.commitInteractiveAuthorization()
          const connected = await runtime.connectNow(current.config)
          return {
            name,
            status:
              connected.status === MCP_CONNECTION_STATUS.connected
                ? MCP_OAUTH_START.connected
                : MCP_OAUTH_START.authorized
          }
        }
        if (authorizationUrl === undefined)
          throw new Error("MCP sign-in returned no authorization URL")
        const state = await provider.state()
        const pending = { provider, state }
        pendingOAuth.set(name, pending)
        const release = async () => {
          if (pendingOAuth.get(name) === pending) pendingOAuth.delete(name)
        }
        callbacks.register(
          state,
          name,
          (code) =>
            operations.run(name, async () => {
              if (pendingOAuth.get(name) !== pending) return
              try {
                if (!isAuthorized(await auth(provider, { ...options, authorizationCode: code })))
                  throw new Error("MCP sign-in did not authorize Arden")
                await provider.commitInteractiveAuthorization()
              } finally {
                await release()
              }
              const latest = runtime.get(name)
              if (latest !== authorizationEntry || !latest.config.enabled) return
              await runtime.connectNow(latest.config)
              runtime.reconnectPresetSiblings(latest.config)
            }),
          () => operations.run(name, release),
          provider.loopbackHost
        )
        return { name, authorization_url: authorizationUrl.toString(), status: "pending" }
      }

      const syncAppleModesToHelper = (): Promise<void> =>
        appleModeOps.run("send", async () => {
          const active = runtime.get(APPLE_APPS_SERVER_NAME)
          const channel = active?.channel
          if (active?.status !== MCP_CONNECTION_STATUS.connected || channel === undefined) return
          await channel
            .send({
              jsonrpc: "2.0",
              method: APPLE_APPS_SET_MODES_METHOD,
              params: { modes: currentAppleModes }
            })
            .catch(() => undefined)
        })

      const unsubscribeAppleConnected = runtime.onConnected((config) => {
        if (config.name === APPLE_APPS_SERVER_NAME) void syncAppleModesToHelper()
      })

      yield* Effect.forkScoped(
        Effect.promise(() => Promise.all(configs.map(runtime.refreshAccountIdentity)))
      )
      for (const config of configs) runtime.start(config)
      for (const server of options?.bundled ?? bundledNativeMcpServers(currentAppleModes)) {
        if (!runtime.has(server.name)) {
          runtime.startBundled(
            server.name === APPLE_APPS_SERVER_NAME && !server.args.includes("--modes")
              ? { ...server, args: [...server.args, "--modes", JSON.stringify(currentAppleModes)] }
              : server
          )
        }
      }
      const events = yield* makeMcpEventSubscriptions(runtime.liveEvents)

      yield* Scope.addFinalizer(
        scope,
        Effect.promise(async () => {
          unsubscribeAppleConnected()
          const stopped = runtime.shutdown()
          githubOAuth.cancel()
          await callbacks.close()
          pendingOAuth.clear()
          await stopped
        })
      )

      const installPreset = (presetId: McpPresetId) =>
        tryMcp("install_preset", "storage", "MCP preset could not be installed", () => {
          const definitions = MCP_PRESETS[presetId].servers.map((server): McpStoredServer => ({
            name: server.name,
            presetId,
            enabled: true,
            transport: {
              type: "http",
              url: server.url,
              auth: mcpPresetTransportAuth(presetId),
              headerKeys: []
            }
          }))
          return runServerOperations(
            operations,
            definitions.map((s) => s.name),
            async () => {
              const installed = await runStore(
                "install_preset",
                store.installPreset(presetId, definitions)
              )
              for (const config of installed) if (!runtime.has(config.name)) runtime.start(config)
              return installed.map((config) =>
                runtime.snapshotOne(runtime.requireRuntime(config.name, "install_preset"))
              )
            }
          )
        })

      const persistConfig = (
        op: "create" | "update",
        failMessage: string,
        name: string,
        fn: () => Promise<McpStoredServer>
      ) =>
        Effect.tryPromise({
          try: () =>
            operations.run(name, async () => runtime.snapshotOne(runtime.start(await fn()))),
          catch: (cause) => vaultAwareFailure(op, failMessage, cause)
        })

      const create = (input: CreateInput) =>
        persistConfig("create", "MCP server could not be created", input.name, async () => {
          if (runtime.has(input.name))
            throw mcpError("create", "conflict", "MCP server already exists")
          await runStore("create", store.forgetGlobalRules(input.name))
          const prepared = await secrets.next(input.name, input.transport, undefined, "create")
          const config: McpStoredServer = {
            name: input.name,
            presetId: null,
            enabled: true,
            transport: prepared.transport
          }
          await secrets.save(config, prepared.secrets)
          try {
            await runStore("create", store.create(config))
          } catch (cause) {
            await secrets.clear(config).catch(() => undefined)
            throw cause
          }
          return config
        })

      const update = (name: string, input: UpdateInput) =>
        persistConfig("update", "MCP server could not be updated", name, async () => {
          const current = runtime.requireRuntime(name, "update")
          if (current.config.presetId !== null)
            throw mcpError("update", "invalid", "Trusted MCP preset transports cannot be changed")
          interrupt(name)
          const prepared = await secrets.next(name, input.transport, current.config, "update")
          const config = { ...current.config, transport: prepared.transport }
          const oldT = current.config.transport
          const newT = prepared.transport
          if (
            oldT.type === MCP_TRANSPORT.http &&
            (newT.type !== MCP_TRANSPORT.http || oldT.url !== newT.url || oldT.auth !== newT.auth)
          )
            await runtime.clearOAuth(current.config)
          await runStore("update", store.forgetGlobalRules(name))
          await secrets.save(config, prepared.secrets)
          try {
            await runStore("update", store.save(config))
          } catch (cause) {
            await secrets.save(current.config, prepared.previousSecrets).catch(() => undefined)
            throw cause
          }
          cancelAuth(name)
          cancelRetry(current)
          await closeMcpClient(current)
          return config
        })

      const setEnabled = (name: string, enabled: boolean) =>
        withServer(
          "set_enabled",
          "storage",
          "MCP server state could not be changed",
          name,
          async (current) => {
            const config = await runStore("set_enabled", store.setEnabled(name, enabled))
            cancelAuth(name)
            cancelRetry(current)
            const next = runtime.reset(config, enabled ? "starting" : "disabled")
            await closeMcpClient(current)
            if (enabled) void runtime.connect(config).catch(() => undefined)
            return runtime.snapshotOne(next)
          }
        )

      const reconnect = (name: string) =>
        withServer(
          "reconnect",
          "unavailable",
          "Couldn’t reconnect. Try again.",
          name,
          async (current) => {
            if (!current.config.enabled)
              throw mcpError("reconnect", "invalid", "Disabled MCP servers cannot reconnect")
            cancelAuth(name)
            try {
              return runtime.snapshotOne(
                await runtime.connectNow(current.config, { refreshPath: true })
              )
            } catch (cause) {
              if (cause instanceof McpConnectionError) throw cause
              throw mcpError("reconnect", "unavailable", notAnswering(current.config), cause)
            }
          }
        )

      const remove = (name: string) =>
        withServer(
          "remove",
          "storage",
          "MCP server could not be removed",
          name,
          async (current) => {
            if (current.config.presetId === MCP_PRESET_ID.github) await github.forget()
            await runtime.clearOAuth(current.config)
            await secrets.clear(current.config)
            await runStore("remove", store.forgetGlobalRules(name))
            await runStore("remove", store.remove(name))
            runtime.forget(name)
            cancelRetry(current)
            cancelAuth(name)
            await closeMcpClient(current)
          }
        )

      const githubServers = () =>
        runtime.names().flatMap((name) => {
          const entry = runtime.get(name)
          return entry?.config.presetId === MCP_PRESET_ID.github ? [entry.config] : []
        })

      const reconnectGitHub = async (): Promise<void> => {
        const servers = githubServers()
        await runStore("github", store.invalidatePermissions(servers.map((server) => server.name)))
        for (const server of servers) {
          runtime.interruptConnection(server.name)
          const current = runtime.get(server.name)
          if (current?.config.enabled === true) await runtime.connectNow(current.config)
        }
      }

      const startOAuth = (name: string) =>
        withServer(
          "oauth",
          "unavailable",
          "Sign-in couldn’t start. Try again.",
          name,
          async (current) => {
            const { transport } = current.config
            if (current.config.presetId === MCP_PRESET_ID.github && current.config.enabled) {
              try {
                const url = await githubOAuth.start({
                  beforeCommit: () => runStore("oauth", store.forgetGlobalRules(name)),
                  onConnected: async () => {
                    await github.useApp()
                    await reconnectGitHub()
                  },
                  onFailure: async () => {
                    await runtime.connectNow(current.config)
                  }
                })
                cancelRetry(current)
                runtime.reset(current.config, "needs_auth")
                await closeMcpClient(current)
                return { name, authorization_url: url, status: "pending" as const }
              } catch (cause) {
                throw oauthStartFailure(
                  cause,
                  "GitHub needs app credentials. Open Manage to set up your app.",
                  "GitHub sign-in couldn’t start. Try again."
                )
              }
            }
            if (
              !current.config.enabled ||
              transport.type !== MCP_TRANSPORT.http ||
              transport.auth !== MCP_AUTH.oauth
            )
              throw mcpError("oauth", "invalid", "MCP server does not use OAuth")
            await runStore("oauth", store.forgetGlobalRules(name))
            try {
              return await startStandardOAuth(current, transport.url)
            } catch (cause) {
              throw oauthStartFailure(
                cause,
                mcpSignInNotSetUpDetail(current.config),
                notAnswering(current.config)
              )
            }
          }
        )

      const reconnectAfterFailure = (name: string, failed: Client): Promise<void> =>
        operations.run(name, async () => {
          const current = runtime.get(name)
          if (current === undefined || !current.config.enabled) return
          if (current.status === MCP_CONNECTION_STATUS.connected && current.client !== failed)
            return
          await runtime.connectNow(current.config, { status: "reconnecting" })
        })

      const assertAppleCallAllowed = (input: McpToolCall, binding?: McpToolBinding): void => {
        if (input.serverName !== APPLE_APPS_SERVER_NAME) return
        const app =
          appleAppForTool(input.remoteName) ??
          (binding === undefined ? undefined : appleAppForTool(binding.fullName))
        if (app === undefined) return
        const mode = currentAppleModes[app]
        if (binding === undefined) {
          if (mode === APPLE_APP_MODE.off)
            throw mcpError("call", "invalid", appleToolDisallowedMessage(app, mode))
          return
        }
        if (!allowsAppleTool(mode, binding.readOnly)) {
          throw mcpError("call", "invalid", appleToolDisallowedMessage(app, mode))
        }
      }

      const call = async (input: McpToolCall): Promise<CallToolResult> => {
        assertAppleCallAllowed(input)
        const { client, binding } = resolveMcpCall(runtime.get(input.serverName), input)
        assertAppleCallAllowed(input, binding)
        try {
          return await callMcpTool({ client, binding, input })
        } catch (cause) {
          const transport = runtime.get(input.serverName)?.config.transport.type
          const shouldRetry =
            transport === MCP_TRANSPORT.http &&
            !input.signal.aborted &&
            ((cause instanceof StreamableHTTPError && cause.code === 404) ||
              (cause instanceof McpError &&
                binding.readOnly &&
                cause.code === ErrorCode.ConnectionClosed))
          if (!shouldRetry) throw cause
          await reconnectAfterFailure(input.serverName, client)
          assertAppleCallAllowed(input)
          const retry = resolveMcpCall(runtime.get(input.serverName), input)
          assertAppleCallAllowed(input, retry.binding)
          return callMcpTool({
            client: retry.client,
            binding: retry.binding,
            input: { ...input, onSent: () => undefined }
          })
        }
      }

      const appleAppsState = Effect.fn("McpConnections.appleAppsState")(function* (probeOptions?: {
        readonly refresh?: boolean
      }): Effect.fn.Return<AppleAppsStateWire, McpConnectionError> {
        const modes = yield* appleAppsStore.modes().pipe(Effect.mapError(appleAppsStoreFailure))
        currentAppleModes = modes
        const status = yield* statusProbe(probeOptions)
        return { modes, status } satisfies AppleAppsStateWire
      })

      const updateAppleAppsModes = Effect.fn("McpConnections.updateAppleAppsModes")(function* (
        update: AppleAppModesUpdate
      ): Effect.fn.Return<AppleAppsStateWire, McpConnectionError> {
        const nextModes = yield* appleModeLock.withPermit(
          Effect.gen(function* () {
            const previousModes = yield* appleAppsStore
              .modes()
              .pipe(Effect.mapError(appleAppsStoreFailure))
            const updated = yield* appleAppsStore
              .updateModes(update)
              .pipe(Effect.mapError(appleAppsStoreFailure))
            currentAppleModes = updated
            runtime.updateBundledArgs(APPLE_APPS_SERVER_NAME, appleAppsLaunchArgs(updated))
            if (
              previousModes.messages === APPLE_APP_MODE.off &&
              updated.messages !== APPLE_APP_MODE.off
            ) {
              yield* connectionItems
                .requestBaseline(SIGNAL_SOURCE.imessage)
                .pipe(Effect.catchCause(() => Effect.void))
            }
            yield* Effect.promise(() => syncAppleModesToHelper())
            runtime.notifyChanged(APPLE_APPS_SERVER_NAME)
            return updated
          })
        )
        const status = yield* statusProbe()
        return { modes: nextModes, status } satisfies AppleAppsStateWire
      })

      const githubState = () =>
        Effect.tryPromise({
          try: () => github.state(),
          catch: (cause) => githubFailure("GitHub connection could not be read", cause)
        })
      const githubOp = (fallback: string, operation: () => Promise<void>) =>
        Effect.tryPromise({
          try: operation,
          catch: (cause) => githubFailure(fallback, cause)
        }).pipe(Effect.andThen(githubState))

      return Context.make(
        McpConnections,
        McpConnections.of({
          github: {
            state: githubState,
            connect: (request) =>
              githubOp("GitHub couldn’t be connected", async () => {
                githubOAuth.cancel()
                await operations.run("github", async () => {
                  await github.connect(request)
                  await runStore("github", store.forgetGlobalRules("github"))
                })
                await Effect.runPromise(installPreset("github"))
                await operations.run("github", reconnectGitHub)
              }),
            setReadOnly: (readOnly) =>
              githubOp("GitHub’s read-only setting couldn’t be changed", () =>
                operations.run("github", async () => {
                  await github.setReadOnly(readOnly)
                  await reconnectGitHub()
                })
              ),
            disconnect: () =>
              githubOp("GitHub couldn’t be disconnected", async () => {
                githubOAuth.cancel()
                for (const server of githubServers()) await Effect.runPromise(remove(server.name))
                await operations.run("github", () => github.forget())
              }),
            token: () =>
              Effect.tryPromise({
                try: () => github.token(),
                catch: (cause) => githubFailure("GitHub token could not be read", cause)
              })
          },
          appleApps: {
            modes: () =>
              appleAppsStore.modes().pipe(
                Effect.tap((modes) =>
                  Effect.sync(() => {
                    currentAppleModes = modes
                  })
                ),
                Effect.mapError(appleAppsStoreFailure)
              ),
            state: appleAppsState,
            updateModes: updateAppleAppsModes
          },
          snapshot: () => Effect.sync(runtime.snapshot),
          installPreset,
          create,
          update,
          setEnabled,
          reconnect,
          remove,
          startOAuth,
          bindings: () =>
            runtime.bindings().filter((binding) => allowsAppleBinding(binding, currentAppleModes)),
          runBindings: () =>
            runtime
              .runBindings()
              .filter((binding) => allowsAppleBinding(binding, currentAppleModes)),
          onConnected: (listener) =>
            runtime.onConnected((config) =>
              listener({
                presetId: config.presetId ?? undefined,
                url: config.transport.type === MCP_TRANSPORT.http ? config.transport.url : undefined
              })
            ),
          onChanged: runtime.onChanged,
          call,
          presetAccessToken: (presetId) =>
            tryMcp("oauth", "unavailable", "Preset token could not be read", async () => {
              if (presetId === MCP_PRESET_ID.github) {
                const enabledEntry = runtime
                  .names()
                  .map((name) => runtime.get(name))
                  .find(
                    (entry): entry is RuntimeEntry =>
                      entry !== undefined &&
                      entry.config.presetId === MCP_PRESET_ID.github &&
                      entry.config.enabled
                  )
                if (enabledEntry === undefined) return undefined
                const access = await github.accessToken()
                if (access === undefined) return undefined
                const snapshot = runtime.snapshotOne(enabledEntry)
                return {
                  token: access.token,
                  source: access.source,
                  account:
                    snapshot.account.kind === "identified" ? snapshot.account.identity : undefined
                }
              }
              const entry = runtime
                .names()
                .map((name) => runtime.get(name))
                .find(
                  (candidate): candidate is RuntimeEntry =>
                    candidate !== undefined &&
                    candidate.config.presetId === presetId &&
                    candidate.config.enabled &&
                    candidate.config.transport.type === MCP_TRANSPORT.http &&
                    candidate.config.transport.auth === MCP_AUTH.oauth
                )
              if (entry === undefined) return undefined
              const token = await readPresetOAuthToken({
                config: entry.config,
                vault,
                credentials
              })
              if (token === undefined) return undefined
              const snapshot = runtime.snapshotOne(entry)
              return {
                token,
                source: "oauth",
                account:
                  snapshot.account.kind === "identified" ? snapshot.account.identity : undefined
              }
            })
        })
      ).pipe(Context.add(McpEvents, events))
    })
  )
