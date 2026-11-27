import {
  routeFor,
  strictDecoderFor,
  strictEncoderFor,
  strictProjectedDecoderFor
} from "../common/boundary.js"
import {
  GitHubConnectRequestSchema,
  GitHubConnectionStateSchema,
  GitHubReadOnlyRequestSchema,
  McpCreateServerRequestSchema,
  McpOAuthStartResponseSchema,
  McpOfferDeclineReceiptSchema,
  McpOfferDeclineRequestSchema,
  McpOfferListSchema,
  McpPresetIdSchema,
  McpPresetInstallResponseSchema,
  McpPresetListResponseSchema,
  McpRemoveReceiptSchema,
  McpServerListResponseSchema,
  McpServerNameSchema,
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
export const mcpOAuthRedirectUri = "http://127.0.0.1:19876/mcp/oauth/callback"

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
  removed: strictDecoderFor(McpRemoveReceiptSchema, "Invalid MCP removal response"),
  offers: strictDecoderFor(McpOfferListSchema, "Invalid MCP offer list"),
  offerDeclined: strictDecoderFor(McpOfferDeclineReceiptSchema, "Invalid MCP offer response"),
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
