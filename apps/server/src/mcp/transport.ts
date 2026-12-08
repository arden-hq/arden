import {
  MCP_AUTH,
  MCP_OAUTH_CLIENT,
  MCP_OAUTH_LOOPBACK_HOST,
  MCP_PRESET_AUTH,
  MCP_TRANSPORT,
  type McpOAuthLoopbackHost
} from "@arden-hq/protocol/mcp"
import { HTTP_METHOD } from "@arden-hq/relay-protocol"
import { formatBytes } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { cutText } from "@arden-hq/std/text"
import {
  extractWWWAuthenticateParams,
  UnauthorizedError
} from "@modelcontextprotocol/sdk/client/auth.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type {
  FetchLike,
  Transport,
  TransportSendOptions
} from "@modelcontextprotocol/sdk/shared/transport.js"
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"
import { access, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, resolve } from "node:path"

import type { McpStoredServer, McpStoredTransport } from "../persistence/mcp/store.js"
import { withSafeGit } from "../runtime/git-environment.js"
import { mergePath, resolveLoginShellPath } from "../runtime/login-shell-path.js"
import { locateExecutable } from "../runtime/which.js"
import { MCP_FAILURE_REASON, MCP_PATH_SOURCE, McpStartFailure } from "./errors.js"
import {
  ensureFreshMcpOAuthToken,
  MCP_OAUTH_REFRESH_SKEW_SECONDS,
  McpOAuthProvider
} from "./oauth.js"
import {
  MCP_PRESETS,
  resolveMcpPresetServer,
  usesPresetToken,
  type McpPresetDefinition,
  type McpStaticOAuthMetadata
} from "./presets.js"
import { KeyedSerialQueue } from "./serial.js"
import { resolveMcpOAuthClient, type McpOAuthVault, type McpOAuthVaultTarget } from "./vault.js"

const INHERITED_VARIABLES = [
  "HOME",
  "LOGNAME",
  "USER",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TZ",
  "__CF_USER_TEXT_ENCODING",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA"
] as const

type StdioTransport = Extract<McpStoredTransport, { readonly type: typeof MCP_TRANSPORT.stdio }>

export interface McpStdioLaunch {
  readonly executable: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly environment: Readonly<Record<string, string>>
  readonly secretValues: ReadonlyArray<string>
}

export const prepareMcpStdioLaunch = async ({
  transport,
  secrets,
  loginPath,
  inherited = process.env,
  home = homedir()
}: {
  readonly transport: StdioTransport
  readonly secrets: Readonly<Record<string, string>>
  readonly loginPath: string | undefined
  readonly inherited?: NodeJS.ProcessEnv
  readonly home?: string
}): Promise<McpStdioLaunch> => {
  const cwd = transport.cwd ?? home
  const folder = await stat(cwd).then(
    (entry) => entry.isDirectory(),
    () => false
  )
  if (!folder) throw new McpStartFailure({ reason: MCP_FAILURE_REASON.badFolder, folder: cwd })
  const searchPath = secrets["PATH"] ?? mergePath(loginPath, inherited["PATH"])
  const command = transport.command.includes("/")
    ? resolve(cwd, transport.command)
    : transport.command
  const executable = await locateExecutable(command, searchPath)
  if (executable === undefined) {
    const exists =
      transport.command.includes("/") &&
      (await access(command).then(
        () => true,
        () => false
      ))
    throw new McpStartFailure(
      exists
        ? { reason: MCP_FAILURE_REASON.notExecutable, path: command }
        : {
            reason: MCP_FAILURE_REASON.commandNotFound,
            command: transport.command,
            pathSource:
              loginPath === undefined ? MCP_PATH_SOURCE.process : MCP_PATH_SOURCE.loginShell
          }
    )
  }
  return {
    executable,
    args: transport.args,
    cwd,
    environment: withSafeGit({
      ...Object.fromEntries(
        INHERITED_VARIABLES.flatMap((name) =>
          inherited[name] === undefined ? [] : [[name, inherited[name]]]
        )
      ),
      NO_UPDATE_NOTIFIER: "1",
      npm_config_update_notifier: "false",
      ...secrets,
      PATH: mergePath(dirname(executable), searchPath)
    }),
    secretValues: Object.values(secrets)
  }
}

const MAX_REDIRECTS = 10
const MAX_TRANSPORT_BYTES = 16 * 1_024 * 1_024
const MAX_TAIL_CHARS = 8 * 1_024
const REDACTED = "[redacted]"
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const STRIP_CHARS =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]|[\u0000-\u0008\u000b-\u001f\u007f]/g
const TOKEN_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, REDACTED],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [
    /\b([A-Za-z_-]*(?:token|secret|password|passwd|api[_-]?key)[A-Za-z_-]*)(\s*[=:]\s*)(["']?)[^\s"']{4,}/gi,
    `$1$2$3${REDACTED}`
  ],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED]
]

export const redactTextSecrets = (text: string): string =>
  TOKEN_PATTERNS.reduce((current, [pattern, repl]) => current.replace(pattern, repl), text)

const redactSecrets = (text: string, secrets: ReadonlyArray<string>): string | undefined => {
  if (secrets.some((secret) => secret.length < 4)) return undefined
  const saved = [...secrets]
    .sort((a, b) => b.length - a.length)
    .reduce((current, secret) => current.split(secret).join(REDACTED), text)
  return redactTextSecrets(saved).slice(-MAX_TAIL_CHARS)
}

class McpHttpResponseTooLargeError extends Error {
  readonly code = "MCP_HTTP_RESPONSE_TOO_LARGE"
  constructor(
    readonly reason: "declared_length" | "streamed_bytes",
    readonly observedBytes: number
  ) {
    super(
      `MCP HTTP response exceeded Arden's ${formatBytes(MAX_TRANSPORT_BYTES)} transport limit (${observedBytes} bytes ${
        reason === "declared_length" ? "declared" : "received"
      }). Ask the MCP server to return a smaller result or a resource link.`
    )
    this.name = "McpHttpResponseTooLargeError"
  }
}

const redirectedRequest = (request: Request, response: Response): Request => {
  const location = response.headers.get("location")
  if (location === null) return request
  const nextUrl = new URL(location, request.url)
  if (nextUrl.origin !== new URL(request.url).origin)
    throw new Error("MCP HTTP redirect to a different origin is not allowed")
  const becomesGet =
    response.status === 303 ||
    ((response.status === 301 || response.status === 302) && request.method === HTTP_METHOD.POST)
  if (!becomesGet) return new Request(nextUrl, request)
  const headers = new Headers(request.headers)
  for (const name of ["content-encoding", "content-length", "content-type", "transfer-encoding"])
    headers.delete(name)
  return new Request(nextUrl, {
    method: request.method === "HEAD" ? "HEAD" : HTTP_METHOD.GET,
    headers,
    signal: request.signal
  })
}

const boundedResponse = async (response: Response): Promise<Response> => {
  const declaredBytes = Number(response.headers.get("content-length"))
  if (Number.isFinite(declaredBytes) && declaredBytes > MAX_TRANSPORT_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    throw new McpHttpResponseTooLargeError("declared_length", declaredBytes)
  }
  if (response.body === null) return response
  const sse = response.headers.get("content-type")?.includes("text/event-stream") === true
  let bytes = 0
  let lineFeeds = 0
  return new Response(
    response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (sse) {
            for (const byte of chunk) {
              if (byte === 0x0d) continue
              lineFeeds = byte === 0x0a ? lineFeeds + 1 : 0
              bytes = lineFeeds >= 2 ? 0 : bytes + 1
            }
          } else {
            bytes += chunk.byteLength
          }
          if (bytes > MAX_TRANSPORT_BYTES) {
            controller.error(new McpHttpResponseTooLargeError("streamed_bytes", bytes))
            return
          }
          controller.enqueue(chunk)
        }
      })
    ),
    response
  )
}

export const createSameOriginFetch = (): FetchLike => async (input, init) => {
  let request = new Request(input, { ...init, redirect: "manual" })
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await globalThis.fetch(request.clone(), { redirect: "manual" })
    if (!REDIRECT_STATUSES.has(response.status) || response.headers.get("location") === null)
      return boundedResponse(response)
    if (redirects === MAX_REDIRECTS) {
      await response.body?.cancel()
      break
    }
    const next = redirectedRequest(request, response)
    await response.body?.cancel()
    request = next
  }
  throw new Error("MCP HTTP request exceeded the redirect limit")
}

export type McpOwnedTransport = McpStdioTransport | StreamableHTTPClientTransport

export interface McpTransportOptions {
  readonly vault?: McpOAuthVault
  readonly credentials: KeyedSerialQueue
  readonly onAuthorization: (url: URL) => void
  readonly beforeIdentityReplacement: () => Promise<void>
  readonly transportSecrets: Readonly<Record<string, string>>
  readonly refreshPath: boolean
  readonly presetHeaders: () => Promise<Readonly<Record<string, string>>>
  readonly wrapFetch: (fetch: FetchLike) => FetchLike
}

export const mcpOAuthVaultTarget = (config: McpStoredServer): McpOAuthVaultTarget => {
  if (config.transport.type !== MCP_TRANSPORT.http)
    throw new Error("Only HTTP MCP servers have OAuth credential targets")
  if (config.presetId === null)
    return {
      credentialKey: `server:${config.name}`,
      binding: `server:${config.name}:${config.transport.url}`
    }
  const auth = MCP_PRESETS[config.presetId].auth
  if (resolveMcpPresetServer(config) === undefined || auth.type !== MCP_PRESET_AUTH.oauth)
    throw new Error("Stored MCP preset identity does not match its trusted definition")
  return { credentialKey: auth.credentialKey, binding: `preset:${config.presetId}` }
}

export const mcpStaticOAuth = (config: McpStoredServer): McpStaticOAuthMetadata | undefined => {
  if (config.presetId === null || resolveMcpPresetServer(config) === undefined) return undefined
  const auth = MCP_PRESETS[config.presetId].auth
  return auth.type === MCP_PRESET_AUTH.oauth && auth.clientType === MCP_OAUTH_CLIENT.confidential
    ? auth
    : undefined
}

export const mcpOAuthLoopbackHost = (config: McpStoredServer): McpOAuthLoopbackHost => {
  if (config.presetId === null || resolveMcpPresetServer(config) === undefined)
    return MCP_OAUTH_LOOPBACK_HOST.ipv4
  const preset: McpPresetDefinition = MCP_PRESETS[config.presetId]
  return preset.auth.type === MCP_PRESET_AUTH.oauth
    ? (preset.auth.loopbackHost ?? MCP_OAUTH_LOOPBACK_HOST.ipv4)
    : MCP_OAUTH_LOOPBACK_HOST.ipv4
}

export const mcpServiceTitle = (config: McpStoredServer): string =>
  config.presetId === null ? config.name : MCP_PRESETS[config.presetId].title

export const mcpSignInNotSetUpDetail = (config: McpStoredServer): string =>
  `${mcpServiceTitle(config)} needs app credentials. Open Manage to set up your own app.`

export const assertMcpSignInSetUp = async (
  config: McpStoredServer,
  vault: McpOAuthVault | undefined
): Promise<void> => {
  const staticOAuth = mcpStaticOAuth(config)
  if (staticOAuth !== undefined) {
    await resolveMcpOAuthClient(vault, {
      clientIdReference: staticOAuth.clientIdReference,
      clientSecretReference: staticOAuth.clientSecretReference
    })
  }
}

const isServerEndpointRequest = (input: string | URL, serverUrl: URL): boolean => {
  const url = new URL(String(input))
  return url.origin === serverUrl.origin && url.pathname === serverUrl.pathname
}

const bearerToken = (headers: Headers): string | undefined => {
  const value = headers.get("authorization")
  if (value === null) return undefined
  const match = /^Bearer\s+(\S+)$/iu.exec(value.trim())
  return match?.[1]
}

export const createOAuthRefreshFetch =
  ({
    serverUrl,
    provider,
    credentials,
    credentialKey,
    baseFetch
  }: {
    readonly serverUrl: URL
    readonly provider: McpOAuthProvider
    readonly credentials: KeyedSerialQueue
    readonly credentialKey: string
    readonly baseFetch: FetchLike
  }): FetchLike =>
  async (input, init) => {
    if (!isServerEndpointRequest(input, serverUrl)) return baseFetch(input, init)

    const headers = new Headers(init?.headers)
    let sentToken = bearerToken(headers)

    if (sentToken !== undefined) {
      const current = await provider.tokens()
      if (
        current !== undefined &&
        current.expires_in !== undefined &&
        current.expires_in <= MCP_OAUTH_REFRESH_SKEW_SECONDS &&
        current.refresh_token !== undefined
      ) {
        const refreshed = await ensureFreshMcpOAuthToken({
          provider,
          credentials,
          credentialKey,
          serverUrl,
          fetchFn: baseFetch
        })
        if (refreshed.kind === "needs_auth") throw new UnauthorizedError()
        sentToken = refreshed.accessToken
        headers.set("Authorization", `Bearer ${sentToken}`)
      }
    }

    const response = await baseFetch(input, { ...init, headers })
    if (response.status !== 401 || sentToken === undefined) return response

    const { resourceMetadataUrl } = extractWWWAuthenticateParams(response)
    await response.body?.cancel().catch(() => undefined)
    const refreshed = await ensureFreshMcpOAuthToken({
      provider,
      credentials,
      credentialKey,
      serverUrl,
      ...(resourceMetadataUrl === undefined ? {} : { resourceMetadataUrl }),
      fetchFn: baseFetch,
      forceRefreshIfToken: sentToken
    })
    if (refreshed.kind === "needs_auth") throw new UnauthorizedError()

    const retryHeaders = new Headers(headers)
    retryHeaders.set("Authorization", `Bearer ${refreshed.accessToken}`)
    const retried = await baseFetch(input, { ...init, headers: retryHeaders })
    if (retried.status === 401) {
      await retried.body?.cancel().catch(() => undefined)
      throw new UnauthorizedError()
    }
    return retried
  }

export const makeMcpTransport = async (
  config: McpStoredServer,
  options: McpTransportOptions
): Promise<McpOwnedTransport> => {
  const value = config.transport
  if (value.type === MCP_TRANSPORT.stdio) {
    return new McpStdioTransport(
      await prepareMcpStdioLaunch({
        transport: value,
        secrets: options.transportSecrets,
        loginPath: await resolveLoginShellPath({ refresh: options.refreshPath })
      })
    )
  }
  const baseFetch = createSameOriginFetch()
  const serverUrl = new URL(value.url)
  if (usesPresetToken(config)) {
    return new StreamableHTTPClientTransport(serverUrl, {
      fetch: options.wrapFetch(async (input, init) => {
        const merged = new Headers(init?.headers)
        for (const [k, v] of Object.entries(await options.presetHeaders())) merged.set(k, v)
        return baseFetch(input, { ...init, headers: merged })
      })
    })
  }
  const staticOAuth = mcpStaticOAuth(config)
  const loopbackHost = mcpOAuthLoopbackHost(config)
  const target = value.auth === MCP_AUTH.oauth ? mcpOAuthVaultTarget(config) : undefined
  const oauth =
    target === undefined
      ? undefined
      : new McpOAuthProvider({
          target,
          ...(options.vault === undefined ? {} : { vault: options.vault }),
          ...(staticOAuth === undefined ? {} : { staticOAuth }),
          loopbackHost,
          credentials: options.credentials,
          onAuthorization: options.onAuthorization,
          beforeIdentityReplacement: options.beforeIdentityReplacement
        })
  const httpFetch =
    oauth === undefined || target === undefined
      ? baseFetch
      : createOAuthRefreshFetch({
          serverUrl,
          provider: oauth,
          credentials: options.credentials,
          credentialKey: target.credentialKey,
          baseFetch
        })
  return new StreamableHTTPClientTransport(serverUrl, {
    fetch: options.wrapFetch(httpFetch),
    ...(oauth === undefined ? {} : { authProvider: oauth }),
    ...(value.auth === MCP_AUTH.headers
      ? { requestInit: { headers: options.transportSecrets } }
      : {})
  })
}

export class McpStdioTransport implements Transport {
  onclose?: NonNullable<Transport["onclose"]>
  onerror?: NonNullable<Transport["onerror"]>
  onmessage?: NonNullable<Transport["onmessage"]>

  private readonly inner: StdioClientTransport
  private stderrText = ""
  private closePromise: Promise<void> | undefined
  private ended = false

  constructor(private readonly launch: McpStdioLaunch) {
    this.inner = new StdioClientTransport({
      command: launch.executable,
      args: [...launch.args],
      cwd: launch.cwd,
      env: { ...launch.environment },
      stderr: "pipe",
      maxBufferSize: MAX_TRANSPORT_BYTES
    })
    this.inner.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const next = this.stderrText + text.replace(STRIP_CHARS, "")
      if (next.length <= MAX_TAIL_CHARS) {
        this.stderrText = next
        return
      }
      const cut = next.slice(next.length - MAX_TAIL_CHARS)
      const lineStart = cut.indexOf("\n")
      this.stderrText = lineStart === -1 ? "" : cut.slice(lineStart + 1)
    })
    this.inner.stderr?.on("error", () => undefined)
  }

  get executable(): string {
    return this.launch.executable
  }

  get exited(): boolean {
    return this.ended
  }

  stderrTail(): string | undefined {
    const text = this.stderrText
      .split("\n")
      .map((line) => cutText(line.replace(/\r$/, "").trimEnd(), 1_000))
      .join("\n")
      .trim()
    return text.length === 0 ? undefined : redactSecrets(text, this.launch.secretValues)
  }

  diagnostics(cause: unknown): string | undefined {
    const message = errorMessage(cause)
    const tail = this.stderrTail()
    return redactSecrets(
      tail === undefined ? message : `${message}\n\nstderr:\n${tail}`,
      this.launch.secretValues
    )
  }

  async start(): Promise<void> {
    this.inner.onmessage = (message) => this.onmessage?.(message)
    this.inner.onerror = (cause) => this.onerror?.(cause)
    this.inner.onclose = () => {
      this.ended = true
      this.onclose?.()
    }
    try {
      await this.inner.start()
    } catch (cause) {
      this.ended = true
      await this.close()
      throw cause
    }
  }

  async close(): Promise<void> {
    this.closePromise ??= this.inner.close()
    await this.closePromise
  }

  send(message: JSONRPCMessage, _options?: TransportSendOptions): Promise<void> {
    return this.inner.send(message)
  }
}
