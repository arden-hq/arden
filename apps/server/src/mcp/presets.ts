import { McpPresetIdSchema } from "@arden-hq/protocol/effect/mcp"
import {
  MCP_AUTH,
  MCP_OAUTH_CLIENT,
  MCP_PRESET_AUTH,
  MCP_TRANSPORT,
  mcpOAuthClientReferences,
  type McpAuth,
  type McpOAuthClient,
  type McpOAuthLoopbackHost,
  type McpPreset,
  type McpPresetId
} from "@arden-hq/protocol/mcp"

interface McpOAuthMetadata {
  readonly credentialKey: string
  readonly clientType: McpOAuthClient
  readonly scopes: ReadonlyArray<string>
  readonly loopbackHost?: McpOAuthLoopbackHost
}

export interface McpStaticOAuthMetadata extends McpOAuthMetadata {
  readonly clientType: typeof MCP_OAUTH_CLIENT.confidential
  readonly expectedIssuer: string
  readonly clientIdReference: string
  readonly clientSecretReference: string
}

type McpPresetAuth =
  | (McpStaticOAuthMetadata & { readonly type: typeof MCP_PRESET_AUTH.oauth })
  | (McpOAuthMetadata & {
      readonly type: typeof MCP_PRESET_AUTH.oauth
      readonly clientType: typeof MCP_OAUTH_CLIENT.dynamic
    })
  | { readonly type: typeof MCP_PRESET_AUTH.token }

export interface McpPresetServerDefinition {
  readonly name: string
  readonly title: string
  readonly url: string
}

export interface McpPresetDefinition {
  readonly title: string
  readonly description: string
  readonly setupUrl: string
  readonly servers: ReadonlyArray<McpPresetServerDefinition>
  readonly auth: McpPresetAuth
}

interface PresetCandidate {
  readonly name: string
  readonly presetId: McpPresetId | null
  readonly transport:
    | { readonly type: typeof MCP_TRANSPORT.stdio }
    | {
        readonly type: typeof MCP_TRANSPORT.http
        readonly url: string
        readonly auth: McpAuth
        readonly headerKeys: ReadonlyArray<string>
      }
}

const SLACK_SCOPES = [
  "channels:history",
  "channels:read",
  "chat:write",
  "emoji:read",
  "files:read",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "mpim:history",
  "mpim:read",
  "search:read.files",
  "search:read.im",
  "search:read.mpim",
  "search:read.private",
  "search:read.public",
  "search:read.users",
  "users:read",
  "users:read.email"
] as const

export const MCP_PRESETS = {
  cloudflare: {
    title: "Cloudflare",
    description: "Workers, DNS, and edge logs.",
    setupUrl: "https://developers.cloudflare.com/agents/",
    servers: [{ name: "cloudflare", title: "Cloudflare", url: "https://mcp.cloudflare.com/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:cloudflare", clientType: "dynamic", scopes: [] }
  },
  github: {
    title: "GitHub",
    description: "Repositories, issues, and pull requests.",
    setupUrl: "https://github.com/settings/apps",
    servers: [{ name: "github", title: "GitHub", url: "https://api.githubcopilot.com/mcp" }],
    auth: { type: "token" }
  },
  gitlab: {
    title: "GitLab",
    description: "Repositories, merge requests, and pipelines.",
    setupUrl: "https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/",
    servers: [{ name: "gitlab", title: "GitLab", url: "https://gitlab.com/api/v4/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:gitlab", clientType: "dynamic", scopes: [] }
  },
  granola: {
    title: "Granola",
    description: "Meeting notes and transcripts.",
    setupUrl: "https://www.granola.ai/",
    servers: [{ name: "granola", title: "Granola", url: "https://mcp.granola.ai/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:granola", clientType: "dynamic", scopes: [] }
  },
  linear: {
    title: "Linear",
    description: "Issues, projects, and cycles.",
    setupUrl: "https://linear.app/docs/mcp",
    servers: [{ name: "linear", title: "Linear", url: "https://mcp.linear.app/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:linear", clientType: "dynamic", scopes: [] }
  },
  notion: {
    title: "Notion",
    description: "Pages, databases, and comments.",
    setupUrl: "https://developers.notion.com/guides/mcp/build-mcp-client",
    servers: [{ name: "notion", title: "Notion", url: "https://mcp.notion.com/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:notion", clientType: "dynamic", scopes: [] }
  },
  posthog: {
    title: "PostHog",
    description: "Product analytics, feature flags, and replays.",
    setupUrl: "https://posthog.com/docs/model-context-protocol",
    servers: [{ name: "posthog", title: "PostHog", url: "https://mcp.posthog.com/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:posthog", clientType: "dynamic", scopes: [] }
  },
  sentry: {
    title: "Sentry",
    description: "Errors, issues, and performance traces.",
    setupUrl: "https://mcp.sentry.dev",
    servers: [{ name: "sentry", title: "Sentry", url: "https://mcp.sentry.dev/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:sentry", clientType: "dynamic", scopes: [] }
  },
  slack: {
    title: "Slack",
    description: "Search, read, and send Slack messages and files.",
    setupUrl: "https://docs.slack.dev/authentication/installing-with-oauth",
    servers: [{ name: "slack", title: "Slack", url: "https://mcp.slack.com/mcp" }],
    auth: {
      type: "oauth",
      credentialKey: "preset:slack",
      clientType: "confidential",
      expectedIssuer: "https://mcp.slack.com",
      ...mcpOAuthClientReferences.slack,
      scopes: SLACK_SCOPES
    }
  },
  stripe: {
    title: "Stripe",
    description: "Payments, customers, and invoices.",
    setupUrl: "https://docs.stripe.com/agents/mcp",
    servers: [{ name: "stripe", title: "Stripe", url: "https://mcp.stripe.com" }],
    auth: { type: "oauth", credentialKey: "preset:stripe", clientType: "dynamic", scopes: [] }
  },
  supabase: {
    title: "Supabase",
    description: "Databases, edge functions, and logs.",
    setupUrl: "https://supabase.com/docs/guides/ai/mcp-server",
    servers: [{ name: "supabase", title: "Supabase", url: "https://mcp.supabase.com/mcp" }],
    auth: { type: "oauth", credentialKey: "preset:supabase", clientType: "dynamic", scopes: [] }
  },
  vercel: {
    title: "Vercel",
    description: "Projects, deployments, and platform docs.",
    setupUrl: "https://vercel.com/docs/mcp/vercel-mcp",
    servers: [{ name: "vercel", title: "Vercel", url: "https://mcp.vercel.com" }],
    auth: { type: "oauth", credentialKey: "preset:vercel", clientType: "dynamic", scopes: [] }
  }
} as const satisfies Record<McpPresetId, McpPresetDefinition>

export const mcpPresetCatalog = (): ReadonlyArray<McpPreset> =>
  [...McpPresetIdSchema.literals]
    .sort((left, right) => left.localeCompare(right))
    .map((id) => {
      const preset: McpPresetDefinition = MCP_PRESETS[id]
      return {
        id,
        title: preset.title,
        description: preset.description,
        setupUrl: preset.setupUrl,
        servers: preset.servers.map(({ name, title, url }) => ({ name, title, url })),
        auth:
          preset.auth.type === MCP_PRESET_AUTH.token
            ? { type: "token" }
            : { type: "oauth", clientType: preset.auth.clientType, scopes: preset.auth.scopes }
      }
    })

export const mcpPresetTransportAuth = (
  presetId: McpPresetId
): typeof MCP_AUTH.oauth | typeof MCP_AUTH.none =>
  MCP_PRESETS[presetId].auth.type === MCP_PRESET_AUTH.token ? MCP_AUTH.none : MCP_AUTH.oauth

export const usesPresetToken = (candidate: PresetCandidate): boolean =>
  candidate.presetId !== null &&
  MCP_PRESETS[candidate.presetId].auth.type === MCP_PRESET_AUTH.token &&
  resolveMcpPresetServer(candidate) !== undefined

export const resolveMcpPresetServer = (
  candidate: PresetCandidate
): McpPresetServerDefinition | undefined => {
  if (candidate.presetId === null || candidate.transport.type !== MCP_TRANSPORT.http)
    return undefined
  if (
    candidate.transport.auth !== mcpPresetTransportAuth(candidate.presetId) ||
    candidate.transport.headerKeys.length > 0
  ) {
    return undefined
  }
  const url = candidate.transport.url
  return MCP_PRESETS[candidate.presetId].servers.find(
    (server) => server.name === candidate.name && server.url === url
  )
}
