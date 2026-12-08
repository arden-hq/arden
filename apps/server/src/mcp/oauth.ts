import { parseJsonBody } from "@arden-hq/protocol/common"
import {
  MCP_OAUTH_LOOPBACK_HOST,
  mcpOAuthRedirectUri,
  mcpOAuthRedirectUriFor,
  type McpOAuthLoopbackHost
} from "@arden-hq/protocol/mcp"
import { after, type Timer } from "@arden-hq/std/timer"
import { serverUrlIssue, type ServerUrlIssue } from "@arden-hq/std/url"
import {
  discoverOAuthServerInfo,
  refreshAuthorization,
  selectResourceURL,
  type AuthResult,
  type OAuthClientProvider,
  type OAuthDiscoveryState
} from "@modelcontextprotocol/sdk/client/auth.js"
import {
  InvalidClientError,
  InvalidGrantError,
  UnauthorizedClientError
} from "@modelcontextprotocol/sdk/server/auth/errors.js"
import {
  OAuthClientInformationFullSchema,
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  OAuthTokensSchema,
  OpenIdProviderDiscoveryMetadataSchema,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthTokens
} from "@modelcontextprotocol/sdk/shared/auth.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { Predicate, Schema, type SchemaAST } from "effect"
import { randomBytes } from "node:crypto"

import {
  LOOPBACK_HOST,
  LOOPBACK_PORT,
  listenLoopback,
  type LoopbackListener,
  type LoopbackReply
} from "../connections/loopback-callback.js"
import { currentMillis } from "../runtime/clock.js"
import type { McpStaticOAuthMetadata } from "./presets.js"
import { KeyedSerialQueue } from "./serial.js"
import {
  clearMcpOAuthCredentials,
  readMcpOAuthCredentials,
  resolveMcpOAuthClient,
  writeMcpOAuthCredentials,
  type McpOAuthCredentials,
  type McpOAuthVault,
  type McpOAuthVaultTarget
} from "./vault.js"

const MCP_OAUTH_URL = new URL(mcpOAuthRedirectUri)
const MCP_OAUTH_CALLBACK_PORT = Number(MCP_OAUTH_URL.port)
const MCP_OAUTH_CALLBACK_PATH = MCP_OAUTH_URL.pathname
const CALLBACK_TIMEOUT_MS = 5 * 60_000
const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)
const decodeJsonRecord = Schema.decodeUnknownSync(JsonRecordSchema)
const STRICT: SchemaAST.ParseOptions = { onExcessProperty: "error" }
const TOKEN_ISSUER_KEY = "_arden_issuer"
export const MCP_OAUTH_REFRESH_SKEW_SECONDS = 60

const PERMANENT_GRANT_ERRORS = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "bad_refresh_token",
  "token_revoked",
  "account_inactive"
])
const PERMANENT_CLIENT_ERRORS = new Set([
  "invalid_client",
  "unauthorized_client",
  "incorrect_client_credentials",
  "bad_client_secret"
])

const issuersMatch = (left: string, right: string): boolean => {
  try {
    return (
      secureUrl(left, "MCP OAuth issuer").toString() ===
      secureUrl(right, "MCP OAuth issuer").toString()
    )
  } catch {
    return false
  }
}

const normalizeHttp200OAuthErrorFetch =
  (fetchFn: FetchLike): FetchLike =>
  async (input, init) => {
    const response = await fetchFn(input, init)
    if (!response.ok) return response
    const contentType = response.headers.get("content-type")
    if (contentType === null || !contentType.includes("json")) return response
    let body: unknown
    try {
      body = await parseJsonBody(response.clone())
    } catch {
      return response
    }
    if (!Predicate.isObject(body) || typeof body["access_token"] === "string") return response
    const error = body["error"]
    if (typeof error !== "string") return response
    const description =
      typeof body["error_description"] === "string" ? body["error_description"] : error
    if (PERMANENT_GRANT_ERRORS.has(error)) {
      await response.body?.cancel().catch(() => undefined)
      return Response.json(
        { error: "invalid_grant", error_description: description },
        { status: 400 }
      )
    }
    if (PERMANENT_CLIENT_ERRORS.has(error)) {
      await response.body?.cancel().catch(() => undefined)
      return Response.json(
        { error: "invalid_client", error_description: description },
        { status: 400 }
      )
    }
    return response
  }

export const resolveMcpOAuthScope = ({
  configuredScope,
  discovery
}: {
  readonly configuredScope?: string | undefined
  readonly discovery: OAuthDiscoveryState | undefined
}): string | undefined => {
  if (configuredScope !== undefined && configuredScope.trim().length > 0) return configuredScope
  const resourceScopes = discovery?.resourceMetadata?.scopes_supported
  if (resourceScopes === undefined || resourceScopes.length === 0) return undefined
  const authServer = discovery?.authorizationServerMetadata
  const supportsRefresh =
    authServer?.grant_types_supported === undefined ||
    authServer.grant_types_supported.includes("refresh_token")
  const supportsOfflineAccess = authServer?.scopes_supported?.includes("offline_access") === true
  const scopes = [...resourceScopes]
  if (supportsRefresh && supportsOfflineAccess && !scopes.includes("offline_access")) {
    scopes.push("offline_access")
  }
  return scopes.join(" ")
}

export const prepareInteractiveMcpOAuth = async ({
  provider,
  serverUrl,
  configuredScope,
  fetchFn
}: {
  readonly provider: McpOAuthProvider
  readonly serverUrl: string
  readonly configuredScope?: string | undefined
  readonly fetchFn: FetchLike
}): Promise<string | undefined> => {
  const existingDiscovery = await provider.discoveryState()
  const existingResourceMetadataUrl =
    existingDiscovery?.resourceMetadataUrl === undefined
      ? undefined
      : new URL(existingDiscovery.resourceMetadataUrl)
  const needsDiscovery =
    existingDiscovery?.authorizationServerMetadata === undefined ||
    (configuredScope === undefined && existingDiscovery.resourceMetadata === undefined)
  const discovered = needsDiscovery
    ? await discoverOAuthServerInfo(serverUrl, {
        ...(existingResourceMetadataUrl === undefined
          ? {}
          : { resourceMetadataUrl: existingResourceMetadataUrl }),
        fetchFn
      })
    : undefined
  const discovery: OAuthDiscoveryState | undefined =
    discovered === undefined
      ? existingDiscovery
      : {
          authorizationServerUrl: String(discovered.authorizationServerUrl),
          ...(existingDiscovery?.resourceMetadataUrl === undefined
            ? {}
            : { resourceMetadataUrl: existingDiscovery.resourceMetadataUrl }),
          ...(discovered.resourceMetadata === undefined
            ? {}
            : { resourceMetadata: discovered.resourceMetadata }),
          ...(discovered.authorizationServerMetadata === undefined
            ? {}
            : { authorizationServerMetadata: discovered.authorizationServerMetadata })
        }
  const scope = resolveMcpOAuthScope({ configuredScope, discovery })
  await provider.prepareInteractiveAuthorization(scope)
  if (discovered !== undefined && discovery !== undefined) {
    await provider.saveDiscoveryState(discovery)
  }
  return scope
}

export type McpOAuthRefreshOutcome =
  | { readonly kind: "authorized"; readonly accessToken: string }
  | { readonly kind: "needs_auth" }

export const ensureFreshMcpOAuthToken = ({
  provider,
  credentials,
  credentialKey,
  serverUrl,
  resourceMetadataUrl,
  fetchFn,
  forceRefreshIfToken
}: {
  readonly provider: McpOAuthProvider
  readonly credentials: KeyedSerialQueue
  readonly credentialKey: string
  readonly serverUrl: string | URL
  readonly resourceMetadataUrl?: URL
  readonly fetchFn: FetchLike
  readonly forceRefreshIfToken?: string
}): Promise<McpOAuthRefreshOutcome> =>
  credentials.run(`${credentialKey}:refresh`, async () => {
    const tokens = await provider.tokens()
    if (tokens === undefined) return { kind: "needs_auth" }
    if (forceRefreshIfToken !== undefined) {
      if (tokens.access_token !== forceRefreshIfToken) {
        return { kind: "authorized", accessToken: tokens.access_token }
      }
    } else if (
      tokens.expires_in === undefined ||
      tokens.expires_in > MCP_OAUTH_REFRESH_SKEW_SECONDS
    ) {
      return { kind: "authorized", accessToken: tokens.access_token }
    }
    if (tokens.refresh_token === undefined) return { kind: "needs_auth" }

    let state = await provider.discoveryState()
    if (state?.authorizationServerMetadata === undefined) {
      const discovered = await discoverOAuthServerInfo(serverUrl, {
        ...(resourceMetadataUrl === undefined ? {} : { resourceMetadataUrl }),
        fetchFn
      })
      await provider.saveDiscoveryState({
        authorizationServerUrl: String(discovered.authorizationServerUrl),
        ...(resourceMetadataUrl === undefined
          ? {}
          : { resourceMetadataUrl: resourceMetadataUrl.toString() }),
        ...(discovered.resourceMetadata === undefined
          ? {}
          : { resourceMetadata: discovered.resourceMetadata }),
        ...(discovered.authorizationServerMetadata === undefined
          ? {}
          : { authorizationServerMetadata: discovered.authorizationServerMetadata })
      })
      state = await provider.discoveryState()
    }
    if (state?.authorizationServerMetadata === undefined) {
      throw new Error("MCP OAuth discovery did not provide authorization server metadata")
    }

    const clientInformation = await provider.clientInformation()
    if (clientInformation === undefined) return { kind: "needs_auth" }
    const issuer = state.authorizationServerUrl
    if (
      (clientInformation.issuer !== undefined && !issuersMatch(clientInformation.issuer, issuer)) ||
      (tokens.issuer !== undefined && !issuersMatch(tokens.issuer, issuer))
    ) {
      return { kind: "needs_auth" }
    }

    const selectedResource = await selectResourceURL(serverUrl, provider, state.resourceMetadata)
    const resource =
      selectedResource !== undefined && state.resourceMetadata !== undefined
        ? state.resourceMetadata.resource
        : selectedResource

    try {
      const refreshed = await refreshAuthorization(issuer, {
        metadata: state.authorizationServerMetadata,
        clientInformation,
        refreshToken: tokens.refresh_token,
        ...(resource === undefined ? {} : { resource }),
        fetchFn: normalizeHttp200OAuthErrorFetch(fetchFn)
      })
      await provider.saveTokens({ ...refreshed, issuer })
      return { kind: "authorized", accessToken: refreshed.access_token }
    } catch (cause) {
      if (cause instanceof InvalidClientError || cause instanceof UnauthorizedClientError) {
        await provider.invalidateCredentials("all")
        return { kind: "needs_auth" }
      }
      if (cause instanceof InvalidGrantError) {
        await provider.invalidateCredentials("tokens")
        return { kind: "needs_auth" }
      }
      throw cause
    }
  })

const SECURE_URL_ISSUE: Record<ServerUrlIssue, string> = {
  invalid: "must be an absolute URL",
  credentials: "must not contain credentials",
  fragment: "must not contain a fragment",
  insecure: "must use HTTPS"
}

const secureUrl = (value: string, label: string): URL => {
  const issue = serverUrlIssue(value)
  if (issue !== undefined) throw new Error(`${label} ${SECURE_URL_ISSUE[issue]}`)
  return new URL(value)
}

const discoveryState = (value: unknown): OAuthDiscoveryState | undefined => {
  if (!Schema.is(JsonRecordSchema)(value) || typeof value.authorizationServerUrl !== "string")
    return undefined
  const oauth =
    value.authorizationServerMetadata === undefined
      ? undefined
      : OAuthMetadataSchema.safeParse(value.authorizationServerMetadata)
  const openId =
    oauth?.success === false
      ? OpenIdProviderDiscoveryMetadataSchema.safeParse(value.authorizationServerMetadata)
      : undefined
  let metadata: OAuthDiscoveryState["authorizationServerMetadata"]
  if (oauth?.success) metadata = oauth.data
  else if (openId?.success) metadata = openId.data
  const parsedResource =
    value.resourceMetadata === undefined
      ? undefined
      : OAuthProtectedResourceMetadataSchema.safeParse(value.resourceMetadata)
  const resource = parsedResource?.success ? parsedResource.data : undefined
  if (
    (value.authorizationServerMetadata !== undefined && metadata === undefined) ||
    (value.resourceMetadata !== undefined && resource === undefined) ||
    (value.resourceMetadataUrl !== undefined && typeof value.resourceMetadataUrl !== "string")
  )
    return undefined
  return {
    authorizationServerUrl: value.authorizationServerUrl,
    ...(value.resourceMetadataUrl === undefined
      ? {}
      : { resourceMetadataUrl: value.resourceMetadataUrl }),
    ...(resource === undefined ? {} : { resourceMetadata: resource }),
    ...(metadata === undefined ? {} : { authorizationServerMetadata: metadata })
  }
}

const validateDiscoveryState = (state: OAuthDiscoveryState): string => {
  for (const [u, label] of [
    [state.authorizationServerUrl, "MCP OAuth authorization server"],
    [state.resourceMetadataUrl, "MCP OAuth resource metadata"],
    ...(state.resourceMetadata?.authorization_servers ?? []).map(
      (s) => [s, "MCP OAuth advertised authorization server"] as const
    )
  ] as const)
    if (u !== undefined) secureUrl(u, label)
  const metadata = state.authorizationServerMetadata
  if (metadata === undefined) throw new Error("MCP OAuth discovery did not provide an issuer")
  const issuer = secureUrl(metadata.issuer, "MCP OAuth issuer")
  for (const [u, label] of [
    [metadata.authorization_endpoint, "MCP OAuth authorization endpoint"],
    [metadata.token_endpoint, "MCP OAuth token endpoint"],
    [metadata.registration_endpoint, "MCP OAuth registration endpoint"]
  ] as const)
    if (u !== undefined) secureUrl(u, label)
  if (metadata.issuer !== state.authorizationServerUrl)
    throw new Error("MCP OAuth issuer does not match the discovered authorization server")
  return issuer.toString()
}

const storedIssuer = (credentials: McpOAuthCredentials): string | undefined => {
  const state = discoveryState(credentials.discovery)
  if (state === undefined) return undefined
  try {
    return validateDiscoveryState(state)
  } catch {
    return undefined
  }
}

export const isAuthorized = (result: AuthResult): result is "AUTHORIZED" => result === "AUTHORIZED"

const CREDENTIAL_FIELD: Record<"client" | "tokens" | "discovery", keyof McpOAuthCredentials> = {
  client: "client_information",
  tokens: "tokens",
  discovery: "discovery"
}

export interface McpOAuthProviderOptions {
  readonly target: McpOAuthVaultTarget
  readonly vault?: McpOAuthVault
  readonly staticOAuth?: McpStaticOAuthMetadata
  readonly loopbackHost?: McpOAuthLoopbackHost
  readonly credentials: KeyedSerialQueue
  readonly onAuthorization: (url: URL) => void
  readonly beforeIdentityReplacement: () => Promise<void>
}

export class McpOAuthProvider implements OAuthClientProvider {
  readonly loopbackHost: McpOAuthLoopbackHost
  readonly redirectUrl: string
  private codeVerifierValue: string | undefined
  private stateValue: string | undefined
  private pendingCredentials: McpOAuthCredentials | undefined

  constructor(private readonly options: McpOAuthProviderOptions) {
    this.loopbackHost =
      options.loopbackHost ?? options.staticOAuth?.loopbackHost ?? MCP_OAUTH_LOOPBACK_HOST.ipv4
    this.redirectUrl = mcpOAuthRedirectUriFor(this.loopbackHost)
  }

  get clientMetadata(): OAuthClientMetadata {
    const oauth = this.options.staticOAuth
    return {
      redirect_uris: [this.redirectUrl],
      client_name: "Arden",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: oauth === undefined ? "none" : "client_secret_post",
      ...(oauth === undefined || oauth.scopes.length === 0 ? {} : { scope: oauth.scopes.join(" ") })
    }
  }

  private read(): Promise<McpOAuthCredentials> {
    if (this.pendingCredentials !== undefined) return Promise.resolve(this.pendingCredentials)
    return this.options.credentials.run(this.options.target.credentialKey, () =>
      readMcpOAuthCredentials(this.options.vault, this.options.target)
    )
  }

  private async mutate(
    operation: (
      credentials: McpOAuthCredentials
    ) => McpOAuthCredentials | Promise<McpOAuthCredentials>
  ): Promise<void> {
    if (this.pendingCredentials !== undefined) {
      this.pendingCredentials = await operation(this.pendingCredentials)
      return
    }
    await this.options.credentials.run(this.options.target.credentialKey, async () => {
      const current = await readMcpOAuthCredentials(this.options.vault, this.options.target)
      await writeMcpOAuthCredentials(
        this.options.vault,
        this.options.target,
        await operation(current)
      )
    })
  }

  async state(): Promise<string> {
    this.stateValue ??= randomBytes(32).toString("hex")
    return this.stateValue
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const staticOAuth = this.options.staticOAuth
    if (staticOAuth !== undefined) {
      const client = await resolveMcpOAuthClient(this.options.vault, {
        clientIdReference: staticOAuth.clientIdReference,
        clientSecretReference: staticOAuth.clientSecretReference
      })
      return {
        client_id: client.clientId,
        client_secret: client.clientSecret,
        issuer: secureUrl(staticOAuth.expectedIssuer, "MCP OAuth expected issuer").toString(),
        token_endpoint_auth_method: "client_secret_post" as const
      }
    }
    const stored = (await this.read()).client_information
    const parsed =
      stored === undefined ? undefined : OAuthClientInformationFullSchema.safeParse(stored)
    return parsed?.success && parsed.data.issuer !== undefined ? parsed.data : undefined
  }

  async saveClientInformation(clientInformation: OAuthClientInformationMixed): Promise<void> {
    if (this.options.staticOAuth !== undefined)
      throw new Error("Static MCP OAuth clients cannot be replaced by dynamic registration")
    const client = decodeJsonRecord(clientInformation, STRICT)
    await this.mutate((credentials) => ({ ...credentials, client_information: client }))
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    const credentials = await this.read()
    if (credentials.tokens === undefined) return undefined
    const value = { ...credentials.tokens }
    const expiresAt = value._arden_expires_at
    const boundIssuer = value[TOKEN_ISSUER_KEY]
    const expectedIssuer = this.options.staticOAuth?.expectedIssuer
    delete value._arden_expires_at
    delete value[TOKEN_ISSUER_KEY]
    if (
      typeof value.refresh_token === "string" &&
      (typeof boundIssuer !== "string" ||
        boundIssuer !== storedIssuer(credentials) ||
        (expectedIssuer !== undefined &&
          boundIssuer !== secureUrl(expectedIssuer, "MCP OAuth expected issuer").toString()))
    )
      return undefined
    if (typeof expiresAt === "number")
      value.expires_in = Math.max(0, Math.floor(expiresAt - currentMillis() / 1_000))
    const parsed = OAuthTokensSchema.safeParse({
      ...value,
      ...(typeof boundIssuer === "string" ? { issuer: boundIssuer } : {})
    })
    return parsed.success ? parsed.data : undefined
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    const stored: Record<string, Schema.Json> = { ...decodeJsonRecord(tokens, STRICT) }
    if (typeof tokens.expires_in === "number")
      stored._arden_expires_at = currentMillis() / 1_000 + tokens.expires_in
    await this.mutate((credentials) => {
      if (
        tokens.refresh_token === undefined &&
        typeof credentials.tokens?.refresh_token === "string"
      )
        stored.refresh_token = credentials.tokens.refresh_token
      if (typeof stored.refresh_token === "string") {
        const issuer = storedIssuer(credentials)
        if (issuer === undefined) throw new Error("MCP OAuth refresh token has no bound issuer")
        stored[TOKEN_ISSUER_KEY] = issuer
      }
      return { ...credentials, tokens: stored }
    })
  }

  async prepareInteractiveAuthorization(requiredScope?: string): Promise<void> {
    const credentials = await this.read()
    const parsed =
      credentials.client_information === undefined
        ? undefined
        : OAuthClientInformationFullSchema.safeParse(credentials.client_information)
    const neededScopes =
      requiredScope === undefined ? [] : requiredScope.split(/\s+/u).filter(Boolean)
    const registeredScope = parsed?.success === true ? parsed.data.scope : undefined
    const registeredScopes =
      registeredScope === undefined ? undefined : new Set(registeredScope.split(/\s+/u))
    const needsOfflineUpgrade =
      neededScopes.includes("offline_access") &&
      registeredScopes === undefined &&
      typeof credentials.tokens?.refresh_token !== "string"
    const scopeMatches =
      neededScopes.length === 0 ||
      (registeredScopes !== undefined
        ? neededScopes.every((scope) => registeredScopes.has(scope))
        : !needsOfflineUpgrade)
    const keepClient =
      this.options.staticOAuth === undefined &&
      parsed?.success === true &&
      parsed.data.issuer !== undefined &&
      parsed.data.redirect_uris.map(String).includes(this.redirectUrl) &&
      scopeMatches
    this.pendingCredentials = {
      ...(keepClient ? { client_information: credentials.client_information } : {}),
      ...(credentials.discovery === undefined ? {} : { discovery: credentials.discovery })
    }
  }

  async commitInteractiveAuthorization(): Promise<void> {
    const next = this.pendingCredentials
    if (next?.tokens === undefined) throw new Error("MCP OAuth authorization did not return tokens")
    await this.options.beforeIdentityReplacement()
    await this.options.credentials.run(this.options.target.credentialKey, () =>
      writeMcpOAuthCredentials(this.options.vault, this.options.target, next)
    )
    this.pendingCredentials = undefined
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    this.options.onAuthorization(authorizationUrl)
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.codeVerifierValue = codeVerifier
  }

  codeVerifier(): string {
    if (this.codeVerifierValue === undefined) throw new Error("MCP OAuth verifier is unavailable")
    return this.codeVerifierValue
  }

  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery"
  ): Promise<void> {
    if (scope === "all") {
      if (this.pendingCredentials !== undefined) this.pendingCredentials = {}
      else {
        await this.options.credentials.run(this.options.target.credentialKey, () =>
          clearMcpOAuthCredentials(this.options.vault, this.options.target)
        )
      }
      this.codeVerifierValue = undefined
      this.stateValue = undefined
      return
    }
    if (scope === "verifier") {
      this.codeVerifierValue = undefined
      return
    }
    if (scope === "client" && this.options.staticOAuth !== undefined) return
    await this.mutate((credentials) => {
      const next = { ...credentials }
      delete next[CREDENTIAL_FIELD[scope]]
      return next
    })
  }

  private validateDiscoveryState(state: OAuthDiscoveryState): void {
    const issuer = validateDiscoveryState(state)
    const expected = this.options.staticOAuth?.expectedIssuer
    if (
      expected !== undefined &&
      issuer !== secureUrl(expected, "MCP OAuth expected issuer").toString()
    )
      throw new Error("MCP OAuth issuer does not match the configured preset")
  }

  async saveDiscoveryState(state: OAuthDiscoveryState): Promise<void> {
    this.validateDiscoveryState(state)
    const discovery = decodeJsonRecord(
      {
        authorizationServerUrl: state.authorizationServerUrl,
        ...(state.resourceMetadataUrl === undefined
          ? {}
          : { resourceMetadataUrl: state.resourceMetadataUrl }),
        ...(state.resourceMetadata === undefined
          ? {}
          : { resourceMetadata: state.resourceMetadata }),
        ...(state.authorizationServerMetadata === undefined
          ? {}
          : { authorizationServerMetadata: state.authorizationServerMetadata })
      },
      STRICT
    )
    await this.mutate((credentials) => ({ ...credentials, discovery }))
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    const state = discoveryState((await this.read()).discovery)
    if (state === undefined) return undefined
    try {
      this.validateDiscoveryState(state)
      return state
    } catch {
      return undefined
    }
  }
}

interface PendingCallback {
  readonly name: string
  readonly expectedHost: McpOAuthLoopbackHost
  readonly complete: (code: string) => Promise<void>
  readonly fail: () => Promise<void>
  readonly timeout: Timer
}

const callbackPage = (status: number, title: string, detail: string): LoopbackReply => ({
  status,
  type: "html",
  body: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:system-ui;padding:3rem;background:#171717;color:#f5f5f5"><h1>${title}</h1><p>${detail}</p></body></html>`
})

export class McpOAuthCallbacks {
  private readonly configuredPort: number | typeof LOOPBACK_PORT.ephemeral
  private listener: LoopbackListener | undefined
  private startPromise: Promise<void> | undefined
  private readonly pending = new Map<string, PendingCallback>()

  constructor(options: { readonly port?: number | typeof LOOPBACK_PORT.ephemeral } = {}) {
    this.configuredPort = options.port ?? MCP_OAUTH_CALLBACK_PORT
  }

  get port(): number | undefined {
    return this.listener?.port
  }

  private activeListener(): LoopbackListener | undefined {
    return this.listener
  }

  async start(loopbackHost: McpOAuthLoopbackHost = MCP_OAUTH_LOOPBACK_HOST.ipv4): Promise<void> {
    const existing = this.activeListener()
    if (existing !== undefined) {
      if (loopbackHost === MCP_OAUTH_LOOPBACK_HOST.localhost) await existing.ensureIpv6()
      return
    }
    const run = (this.startPromise ??= this.listen(loopbackHost))
    try {
      await run
    } finally {
      if (this.startPromise === run) this.startPromise = undefined
    }
    const started = this.activeListener()
    if (loopbackHost === MCP_OAUTH_LOOPBACK_HOST.localhost && started !== undefined) {
      await started.ensureIpv6()
    }
  }

  private async listen(loopbackHost: McpOAuthLoopbackHost): Promise<void> {
    let listener: LoopbackListener | undefined = undefined
    listener = await listenLoopback({
      port: this.configuredPort,
      path: MCP_OAUTH_CALLBACK_PATH,
      host: loopbackHost,
      allowedHosts: [LOOPBACK_HOST.ipv4, LOOPBACK_HOST.localhost],
      respond: ({ host, params }) => {
        const state = params.get("state")
        const pending = state === null ? undefined : this.pending.get(state)
        if (state === null || pending === undefined)
          return callbackPage(400, "Connection failed", "The authorization request expired.")
        if (host !== pending.expectedHost)
          return callbackPage(
            400,
            "Connection failed",
            "The authorization callback host did not match."
          )
        pending.timeout.cancel()
        this.pending.delete(state)
        const code = params.get("code")
        if (params.get("error") !== null || code === null) {
          void pending.fail().catch(() => undefined)
          return callbackPage(400, "Connection failed", "The provider did not authorize Arden.")
        }
        void pending.complete(code).catch(() => undefined)
        return callbackPage(
          200,
          "Authorization received",
          "You can close this tab and return to Arden."
        )
      },
      onError: () => {
        if (this.listener === listener) this.listener = undefined
        void listener?.close()
        for (const cb of [...this.pending.values()]) {
          cb.timeout.cancel()
          void cb.fail().catch(() => undefined)
        }
        this.pending.clear()
      }
    })
    this.listener = listener
  }

  register(
    state: string,
    name: string,
    complete: (code: string) => Promise<void>,
    fail: () => Promise<void>,
    loopbackHost: McpOAuthLoopbackHost = MCP_OAUTH_LOOPBACK_HOST.ipv4
  ): void {
    mcpOAuthRedirectUriFor(loopbackHost)
    this.pending.get(state)?.timeout.cancel()
    const timeout = after(CALLBACK_TIMEOUT_MS, () => {
      this.pending.delete(state)
      void fail().catch(() => undefined)
    })
    this.pending.set(state, { name, expectedHost: loopbackHost, complete, fail, timeout })
  }

  cancel(name: string): void {
    for (const [state, pending] of this.pending) {
      if (pending.name !== name) continue
      pending.timeout.cancel()
      this.pending.delete(state)
    }
  }

  async close(): Promise<void> {
    await this.startPromise?.catch(() => undefined)
    for (const pending of this.pending.values()) pending.timeout.cancel()
    this.pending.clear()
    const listener = this.listener
    this.listener = undefined
    await listener?.close()
  }
}
