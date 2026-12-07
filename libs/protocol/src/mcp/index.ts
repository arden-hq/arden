import {
  decoderFor,
  routeFor,
  strictEncoderFor,
  strictProjectedDecoderFor
} from "../common/boundary.js"
import {
  GitHubConnectRequestSchema,
  GitHubConnectionStateSchema,
  GitHubReadOnlyRequestSchema,
  McpCreateServerRequestSchema,
  McpOAuthStartResponseSchema,
  McpOfferDeclineResponseSchema,
  McpOfferListSchema,
  McpOfferDeclineRequestSchema,
  McpPresetIdSchema,
  McpPresetInstallResponseSchema,
  McpPresetListResponseSchema,
  McpServerListResponseSchema,
  McpServerNameSchema,
  McpServerRemovalSchema,
  McpServerSchema,
  McpSetEnabledRequestSchema,
  McpUpdateServerRequestSchema,
  mapPresetInstall,
  mapServer,
  toGitHubConnectionState,
  toMcpOAuthStart,
  toMcpPresetList,
  toMcpServerList,
  type McpPresetId
} from "./schema.js"

export * from "./schema.js"
export * from "./status.js"

export const mcpOAuthClientReferences = {
  github: {
    clientIdReference: "mcp.github.client-id",
    clientSecretReference: "mcp.github.client-secret"
  },
  slack: {
    clientIdReference: "mcp.slack.client-id",
    clientSecretReference: "mcp.slack.client-secret"
  }
} as const
export const MCP_OAUTH_LOOPBACK_HOST = {
  ipv4: "127.0.0.1",
  localhost: "localhost"
} as const
export type McpOAuthLoopbackHost =
  (typeof MCP_OAUTH_LOOPBACK_HOST)[keyof typeof MCP_OAUTH_LOOPBACK_HOST]

const MCP_OAUTH_LOOPBACK_HOSTS: ReadonlySet<string> = new Set(
  Object.values(MCP_OAUTH_LOOPBACK_HOST)
)

export const mcpOAuthRedirectUriFor = (
  host: McpOAuthLoopbackHost = MCP_OAUTH_LOOPBACK_HOST.ipv4
): string => {
  if (!MCP_OAUTH_LOOPBACK_HOSTS.has(host))
    throw new Error(`Unsupported MCP OAuth loopback host: ${String(host)}`)
  return `http://${host}:19876/mcp/oauth/callback`
}

export const mcpOAuthRedirectUri = mcpOAuthRedirectUriFor(MCP_OAUTH_LOOPBACK_HOST.ipv4)

export const mcpDecoders = {
  presets: strictProjectedDecoderFor(
    McpPresetListResponseSchema,
    toMcpPresetList,
    "Invalid MCP preset catalog"
  ),
  installed: strictProjectedDecoderFor(
    McpPresetInstallResponseSchema,
    mapPresetInstall,
    "Invalid MCP preset installation"
  ),
  list: strictProjectedDecoderFor(
    McpServerListResponseSchema,
    toMcpServerList,
    "Invalid MCP server list"
  ),
  server: strictProjectedDecoderFor(McpServerSchema, mapServer, "Invalid MCP server"),
  oauth: strictProjectedDecoderFor(
    McpOAuthStartResponseSchema,
    toMcpOAuthStart,
    "Invalid MCP OAuth response"
  ),
  offers: decoderFor(McpOfferListSchema, "Invalid MCP offer list"),
  offerDeclined: decoderFor(McpOfferDeclineResponseSchema, "Invalid MCP offer decline"),
  removed: decoderFor(McpServerRemovalSchema, "Invalid MCP server removal"),
  github: strictProjectedDecoderFor(
    GitHubConnectionStateSchema,
    toGitHubConnectionState,
    "Invalid GitHub connection state"
  )
} as const

const encodeSetEnabled = strictEncoderFor(McpSetEnabledRequestSchema, "Invalid MCP enabled request")
const encodeDeclineOffer = strictEncoderFor(
  McpOfferDeclineRequestSchema,
  "Invalid MCP offer request"
)
const encodeGitHubReadOnly = strictEncoderFor(
  GitHubReadOnlyRequestSchema,
  "Invalid GitHub read-only request"
)

export const mcpRequests = {
  create: strictEncoderFor(McpCreateServerRequestSchema, "Invalid MCP server request"),
  update: strictEncoderFor(McpUpdateServerRequestSchema, "Invalid MCP server update"),
  setEnabled: (enabled: boolean): string => encodeSetEnabled({ enabled }),
  declineOffer: (sessionId: string, toolCallId: string): string =>
    encodeDeclineOffer({ session_id: sessionId, tool_call_id: toolCallId }),
  githubConnect: strictEncoderFor(GitHubConnectRequestSchema, "Invalid GitHub connect request"),
  githubReadOnly: (readOnly: boolean): string => encodeGitHubReadOnly({ read_only: readOnly })
} as const

const serverPath = routeFor(
  McpServerNameSchema,
  (name) => `/mcp/servers/${encodeURIComponent(name)}`,
  "Invalid MCP server route"
)

const presetPath = routeFor(
  McpPresetIdSchema,
  (presetId) => `/mcp/presets/${encodeURIComponent(presetId)}`,
  "Invalid MCP preset route"
)

export const mcpRoutes = {
  collection: "/mcp/servers",
  presets: "/mcp/presets",
  declineOffer: "/mcp/offers/decline",
  offers: (sessionId: string): string => `/mcp/offers/${encodeURIComponent(sessionId)}`,
  installPreset: (presetId: McpPresetId): string => `${presetPath(presetId)}/install`,
  server: serverPath,
  enabled: (name: string): string => `${serverPath(name)}/enabled`,
  reconnect: (name: string): string => `${serverPath(name)}/reconnect`,
  oauth: (name: string): string => `${serverPath(name)}/oauth`,
  github: "/mcp/github",
  githubConnect: "/mcp/github/connect",
  githubReadOnly: "/mcp/github/read-only"
} as const
