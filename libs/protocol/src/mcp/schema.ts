import {
  PUBLIC_WEB_URL,
  WEB_PROTOCOL,
  WEB_URL_ISSUE,
  publicWebUrl,
  serverUrlIssue,
  type ServerUrlIssue
} from "@arden-hq/std/url"
import { Schema } from "effect"
import type { Mapped } from "../common/json.js"
import { MCP_CONNECTION_STATUS } from "./status.js"

export const MCP_PRESET_ID = {
  github: "github",
  linear: "linear",
  notion: "notion",
  slack: "slack",
  vercel: "vercel"
} as const
export const MCP_PRESET_AUTH = { oauth: "oauth", token: "token" } as const
export const MCP_OAUTH_CLIENT = { confidential: "confidential", dynamic: "dynamic" } as const
export const MCP_TRANSPORT = { stdio: "stdio", http: "http" } as const
export const MCP_AUTH = { none: "none", oauth: "oauth", headers: "headers" } as const
export const MCP_FOLDER = { keep: "keep", home: "home", folder: "folder" } as const
export const MCP_TOOL_TITLE = { untitled: "untitled", titled: "titled" } as const
export const MCP_EVENT_DELIVERY = { poll: "poll", push: "push", webhook: "webhook" } as const
export const MCP_SERVER_PRESET = { custom: "custom", preset: "preset" } as const
export const MCP_SERVER_DETAIL = { quiet: "quiet", shown: "shown" } as const
export const MCP_DIAGNOSTICS = { clean: "clean", captured: "captured" } as const
export const MCP_ACCOUNT = { unknown: "unknown", identified: "identified" } as const
export const MCP_OAUTH_START = {
  connected: "connected",
  authorized: "authorized",
  pending: "pending"
} as const
export const GITHUB_CONNECTION = { disconnected: "disconnected", connected: "connected" } as const
export const GITHUB_CONNECTION_SOURCE = { token: "token", app: "app" } as const

export const McpServerNameSchema = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_-]{0,31}$/))
const McpRemoteToolNameSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
export const McpPresetIdSchema = Schema.Literals(Object.values(MCP_PRESET_ID))
const McpPresetTitleSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
const McpPresetDescriptionSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1_000)
)
const McpOAuthScopeSchema = Schema.String.check(
  Schema.isPattern(/^[\x21\x23-\x5B\x5D-\x7E]+$/u),
  Schema.isMaxLength(512)
)
const McpQualifiedToolNameSchema = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/))
const McpSecretNameSchema = Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/))
const McpSecretValueSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_384))
const McpSecretRecordSchema = Schema.Record(McpSecretNameSchema, McpSecretValueSchema)

const McpSecretPatchSchema = Schema.Struct({
  set: McpSecretRecordSchema,
  retain: Schema.Array(McpSecretNameSchema)
}).check(
  Schema.makeFilter((patch) => {
    const retain = new Set(patch.retain)
    if (retain.size !== patch.retain.length) {
      return { path: ["retain"], issue: "contains duplicate names" }
    }
    const overlap = Object.keys(patch.set).find((name) => retain.has(name))
    return overlap === undefined ? undefined : { path: ["retain"], issue: `also sets ${overlap}` }
  })
)

const McpCommandSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_048))
const McpArgumentSchema = Schema.String.check(Schema.isMaxLength(8_192))
const McpFolderPathSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4_096),
  Schema.isPattern(/^\//)
)

const MCP_URL_ISSUE: Record<ServerUrlIssue, string> = {
  invalid: "must be an absolute HTTP URL",
  credentials: "must not contain embedded credentials",
  fragment: "must not contain a fragment",
  insecure: "must use HTTPS unless it targets loopback"
}

const McpUrlSchema = Schema.String.check(
  Schema.isMaxLength(4_096),
  Schema.makeFilter((value) => {
    const issue = serverUrlIssue(value)
    return issue === undefined ? undefined : MCP_URL_ISSUE[issue]
  })
)

const McpSetupUrlSchema = Schema.String.check(
  Schema.isMaxLength(4_096),
  Schema.makeFilter((value) => {
    const page = publicWebUrl(value)
    if (page.kind === PUBLIC_WEB_URL.refused && page.issue === WEB_URL_ISSUE.invalid)
      return "must be an absolute HTTPS URL"
    return page.kind === PUBLIC_WEB_URL.ok && page.url.protocol === WEB_PROTOCOL.https
      ? undefined
      : "must be a public HTTPS URL"
  })
)

const McpAuthSchema = Schema.Literals(Object.values(MCP_AUTH))

const SortedUniqueScopesSchema = Schema.Array(McpOAuthScopeSchema).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((scopes) => {
    const expected = [...new Set(scopes)].sort()
    return scopes.every((scope, index) => scope === expected[index])
      ? undefined
      : "must contain sorted unique scopes"
  })
)

const McpPresetServerSchema = Schema.Struct({
  name: McpServerNameSchema,
  title: McpPresetTitleSchema,
  url: McpUrlSchema
})

const McpPresetSchema = Schema.Struct({
  id: McpPresetIdSchema,
  title: McpPresetTitleSchema,
  description: McpPresetDescriptionSchema,
  setup_url: McpSetupUrlSchema,
  servers: Schema.Array(McpPresetServerSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(16),
    Schema.makeFilter((servers) =>
      new Set(servers.map((server) => server.name)).size === servers.length
        ? undefined
        : "contains duplicate server names"
    )
  ),
  auth: Schema.Union([
    Schema.Struct({
      type: Schema.Literal(MCP_PRESET_AUTH.oauth),
      client_type: Schema.Literals(Object.values(MCP_OAUTH_CLIENT)),
      scopes: SortedUniqueScopesSchema
    }),
    Schema.Struct({ type: Schema.Literal(MCP_PRESET_AUTH.token) })
  ])
})

export const McpPresetListResponseSchema = Schema.Struct({
  presets: Schema.Array(McpPresetSchema).check(
    Schema.makeFilter((presets) => {
      const expected = [...presets].sort((left, right) => left.id.localeCompare(right.id))
      return presets.every((preset, index) => preset.id === expected[index]?.id) &&
        new Set(presets.map((preset) => preset.id)).size === presets.length
        ? undefined
        : "must contain sorted unique presets"
    })
  )
})

const McpFolderSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MCP_FOLDER.home) }),
  Schema.Struct({ kind: Schema.Literal(MCP_FOLDER.folder), path: McpFolderPathSchema })
])

const McpFolderInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MCP_FOLDER.keep) }),
  ...McpFolderSchema.members
])

const McpStdioTransportInputSchema = Schema.Struct({
  type: Schema.Literal(MCP_TRANSPORT.stdio),
  command: McpCommandSchema,
  args: Schema.Array(McpArgumentSchema).check(Schema.isMaxLength(128)),
  environment: McpSecretPatchSchema,
  cwd: McpFolderInputSchema
})

const McpHttpTransportInputSchema = Schema.Struct({
  type: Schema.Literal(MCP_TRANSPORT.http),
  url: McpUrlSchema,
  auth: McpAuthSchema,
  headers: McpSecretPatchSchema
}).check(
  Schema.makeFilter((transport) =>
    transport.auth === MCP_AUTH.headers ||
    (Object.keys(transport.headers.set).length === 0 && transport.headers.retain.length === 0)
      ? undefined
      : { path: ["headers"], issue: "requires header authentication" }
  )
)

const McpTransportInputSchema = Schema.Union([
  McpStdioTransportInputSchema,
  McpHttpTransportInputSchema
])

export const McpCreateServerRequestSchema = Schema.Struct({
  name: McpServerNameSchema,
  transport: McpTransportInputSchema
})

export const McpUpdateServerRequestSchema = Schema.Struct({
  transport: McpTransportInputSchema
})

export const McpSetEnabledRequestSchema = Schema.Struct({ enabled: Schema.Boolean })

export const McpOfferDeclineRequestSchema = Schema.Struct({
  session_id: Schema.NonEmptyString,
  tool_call_id: Schema.NonEmptyString
})

const McpOfferOutcomeSchema = Schema.Literals(["open", "connected", "declined", "expired"] as const)
export const McpOfferListSchema = Schema.Struct({
  offers: Schema.Array(
    Schema.Struct({
      tool_call_id: Schema.NonEmptyString,
      outcome: McpOfferOutcomeSchema,
      offered_at: Schema.NonEmptyString
    })
  )
})

const McpOfferDeclineSchema = Schema.Literals(["declined", "already_answered"] as const)
export const McpOfferDeclineReceiptSchema = Schema.Struct({ outcome: McpOfferDeclineSchema })

const McpConnectionStatusSchema = Schema.Literals(Object.values(MCP_CONNECTION_STATUS))

const SortedUniqueNamesSchema = Schema.Array(McpSecretNameSchema).check(
  Schema.makeFilter((names) => {
    const expected = [...new Set(names)].sort()
    return names.every((name, index) => name === expected[index])
      ? undefined
      : "must contain sorted unique names"
  })
)

const McpStdioTransportSchema = Schema.Struct({
  type: Schema.Literal(MCP_TRANSPORT.stdio),
  command: McpCommandSchema,
  args: Schema.Array(McpArgumentSchema).check(Schema.isMaxLength(128)),
  environment_keys: SortedUniqueNamesSchema,
  cwd: McpFolderSchema
})

const McpHttpTransportSchema = Schema.Struct({
  type: Schema.Literal(MCP_TRANSPORT.http),
  url: McpUrlSchema,
  auth: McpAuthSchema,
  header_keys: SortedUniqueNamesSchema
})

const McpTransportSchema = Schema.Union([McpStdioTransportSchema, McpHttpTransportSchema])

const McpToolTitleSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MCP_TOOL_TITLE.untitled) }),
  Schema.Struct({
    kind: Schema.Literal(MCP_TOOL_TITLE.titled),
    text: Schema.String.check(Schema.isMaxLength(512))
  })
])

const McpToolSchema = Schema.Struct({
  name: McpRemoteToolNameSchema,
  full_name: McpQualifiedToolNameSchema,
  title: McpToolTitleSchema,
  description: Schema.String.check(Schema.isMaxLength(32_768))
})

const McpEventSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  description: Schema.String.check(Schema.isMaxLength(32_768)),
  delivery: Schema.Array(Schema.Literals(Object.values(MCP_EVENT_DELIVERY))),
  input_schema: Schema.Record(Schema.String, Schema.Unknown)
})

const McpServerPresetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MCP_SERVER_PRESET.custom) }),
  Schema.Struct({ kind: Schema.Literal(MCP_SERVER_PRESET.preset), id: McpPresetIdSchema })
])

const McpServerDetailSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MCP_SERVER_DETAIL.quiet) }),
  Schema.Struct({
    kind: Schema.Literal(MCP_SERVER_DETAIL.shown),
    text: Schema.String.check(Schema.isMaxLength(1_000))
  })
])

const McpDiagnosticsSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MCP_DIAGNOSTICS.clean) }),
  Schema.Struct({
    kind: Schema.Literal(MCP_DIAGNOSTICS.captured),
    text: Schema.String.check(Schema.isMaxLength(8_192))
  })
])

const McpAccountSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MCP_ACCOUNT.unknown) }),
  Schema.Struct({
    kind: Schema.Literal(MCP_ACCOUNT.identified),
    identity: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))
  })
])

export const McpServerSchema = Schema.Struct({
  name: McpServerNameSchema,
  preset: McpServerPresetSchema,
  enabled: Schema.Boolean,
  status: McpConnectionStatusSchema,
  detail: McpServerDetailSchema,
  diagnostics: McpDiagnosticsSchema,
  account: McpAccountSchema,
  transport: McpTransportSchema,
  tools: Schema.Array(McpToolSchema).check(
    Schema.makeFilter((tools) => {
      const remoteNames = new Set(tools.map((tool) => tool.name))
      const fullNames = new Set(tools.map((tool) => tool.full_name))
      return remoteNames.size === tools.length && fullNames.size === tools.length
        ? undefined
        : "contains duplicate tool names"
    })
  ),
  events: Schema.Array(McpEventSchema)
})

export const McpServerListResponseSchema = Schema.Struct({
  servers: Schema.Array(McpServerSchema)
}).check(
  Schema.makeFilter((response) => {
    const expected = [...response.servers].sort((left, right) =>
      left.name.localeCompare(right.name)
    )
    return response.servers.every((server, index) => server.name === expected[index]?.name) &&
      new Set(response.servers.map((server) => server.name)).size === response.servers.length
      ? undefined
      : { path: ["servers"], issue: "must be sorted with unique names" }
  })
)

export const McpPresetInstallResponseSchema = Schema.Struct({
  preset_id: McpPresetIdSchema,
  servers: Schema.Array(McpServerSchema).check(
    Schema.isMinLength(1),
    Schema.makeFilter((servers) =>
      servers.every((server) => server.preset.kind === MCP_SERVER_PRESET.preset)
        ? undefined
        : { path: ["servers"], issue: "must contain preset-owned servers" }
    )
  )
}).check(
  Schema.makeFilter((response) => {
    const expected = [...response.servers].sort((left, right) =>
      left.name.localeCompare(right.name)
    )
    const exactPreset = response.servers.every(
      (server) =>
        server.preset.kind === MCP_SERVER_PRESET.preset && server.preset.id === response.preset_id
    )
    const sortedUnique =
      response.servers.every((server, index) => server.name === expected[index]?.name) &&
      new Set(response.servers.map((server) => server.name)).size === response.servers.length
    return exactPreset && sortedUnique
      ? undefined
      : { path: ["servers"], issue: "must match the preset and contain sorted unique names" }
  })
)

export const McpOAuthStartResponseSchema = Schema.Union([
  Schema.Struct({
    name: McpServerNameSchema,
    status: Schema.Literals([MCP_OAUTH_START.connected, MCP_OAUTH_START.authorized])
  }),
  Schema.Struct({
    name: McpServerNameSchema,
    status: Schema.Literal(MCP_OAUTH_START.pending),
    authorization_url: McpUrlSchema
  })
])

export const McpRemoveReceiptSchema = Schema.Struct({
  status: Schema.Literal("removed"),
  name: McpServerNameSchema
})

export const GitHubConnectionStateSchema = Schema.Struct({
  connection: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(GITHUB_CONNECTION.disconnected) }),
    Schema.Struct({
      kind: Schema.Literal(GITHUB_CONNECTION.connected),
      read_only: Schema.Boolean,
      source: Schema.Literals(Object.values(GITHUB_CONNECTION_SOURCE))
    })
  ])
})

const GitHubTokenSchema = Schema.String.check(
  Schema.isMinLength(20),
  Schema.isMaxLength(512),
  Schema.isPattern(/^[A-Za-z0-9_]+$/)
)

export const GitHubConnectRequestSchema = Schema.Struct({ token: GitHubTokenSchema })
export const GitHubReadOnlyRequestSchema = Schema.Struct({ read_only: Schema.Boolean })

export type McpPresetId = typeof McpPresetIdSchema.Type
export type McpPresetServer = typeof McpPresetServerSchema.Type
export type McpOAuthClient = (typeof MCP_OAUTH_CLIENT)[keyof typeof MCP_OAUTH_CLIENT]
export type McpSecretPatch = typeof McpSecretPatchSchema.Type
export type McpTransportKind = (typeof MCP_TRANSPORT)[keyof typeof MCP_TRANSPORT]
export type McpAuth = typeof McpAuthSchema.Type
export type McpFolder = typeof McpFolderSchema.Type
export type McpFolderInput = typeof McpFolderInputSchema.Type
export type McpToolTitle = typeof McpToolTitleSchema.Type
export type McpEventDelivery = (typeof MCP_EVENT_DELIVERY)[keyof typeof MCP_EVENT_DELIVERY]
export type McpServerPreset = typeof McpServerPresetSchema.Type
export type McpServerDetail = typeof McpServerDetailSchema.Type
export type McpDiagnostics = typeof McpDiagnosticsSchema.Type
export type McpAccount = typeof McpAccountSchema.Type
export type McpStdioTransportInput = typeof McpStdioTransportInputSchema.Type
export type McpHttpTransportInput = typeof McpHttpTransportInputSchema.Type
export type McpTransportInput = typeof McpTransportInputSchema.Type
export type McpServerInput = typeof McpCreateServerRequestSchema.Type
export type McpServerUpdate = typeof McpUpdateServerRequestSchema.Type
export type McpOfferOutcome = typeof McpOfferOutcomeSchema.Type
export type McpOfferDecline = typeof McpOfferDeclineSchema.Type
export type McpRemoveReceipt = typeof McpRemoveReceiptSchema.Type
export type GitHubConnectionSource =
  (typeof GITHUB_CONNECTION_SOURCE)[keyof typeof GITHUB_CONNECTION_SOURCE]
export type GitHubConnectRequest = typeof GitHubConnectRequestSchema.Type

const mapTool = (tool: typeof McpToolSchema.Type) => ({
  name: tool.name,
  fullName: tool.full_name,
  title: tool.title,
  description: tool.description
})

const mapEvent = (event: typeof McpEventSchema.Type) => ({
  name: event.name,
  description: event.description,
  delivery: event.delivery,
  inputSchema: event.input_schema
})

const mapPreset = (preset: typeof McpPresetSchema.Type) => ({
  id: preset.id,
  title: preset.title,
  description: preset.description,
  setupUrl: preset.setup_url,
  servers: preset.servers,
  auth:
    preset.auth.type === MCP_PRESET_AUTH.token
      ? { type: preset.auth.type }
      : {
          type: preset.auth.type,
          clientType: preset.auth.client_type,
          scopes: preset.auth.scopes
        }
})

const mapTransport = (transport: typeof McpTransportSchema.Type) =>
  transport.type === MCP_TRANSPORT.stdio
    ? {
        type: transport.type,
        command: transport.command,
        args: transport.args,
        environmentKeys: transport.environment_keys,
        cwd: transport.cwd
      }
    : {
        type: transport.type,
        url: transport.url,
        auth: transport.auth,
        headerKeys: transport.header_keys
      }

const mapServerValue = (server: typeof McpServerSchema.Type) => ({
  name: server.name,
  preset: server.preset,
  enabled: server.enabled,
  status: server.status,
  detail: server.detail,
  diagnostics: server.diagnostics,
  account: server.account,
  transport: mapTransport(server.transport),
  tools: server.tools.map(mapTool),
  events: server.events.map(mapEvent)
})

const mapPresetInstallValue = (response: typeof McpPresetInstallResponseSchema.Type) => ({
  presetId: response.preset_id,
  servers: response.servers.map(mapServerValue)
})

const mapPresetListValue = (response: typeof McpPresetListResponseSchema.Type) => ({
  presets: response.presets.map(mapPreset)
})

const mapServerListValue = (response: typeof McpServerListResponseSchema.Type) => ({
  servers: response.servers.map(mapServerValue)
})

const mapOAuthStartValue = (response: typeof McpOAuthStartResponseSchema.Type) =>
  response.status === MCP_OAUTH_START.pending
    ? { name: response.name, status: response.status, authorizationUrl: response.authorization_url }
    : { name: response.name, status: response.status }

const mapGitHubConnectionStateValue = (response: typeof GitHubConnectionStateSchema.Type) => ({
  connection:
    response.connection.kind === GITHUB_CONNECTION.connected
      ? {
          kind: response.connection.kind,
          readOnly: response.connection.read_only,
          source: response.connection.source
        }
      : response.connection
})

export type McpPreset = Mapped<typeof mapPreset>
export type McpPresetOAuth = Extract<
  McpPreset["auth"],
  { readonly type: typeof MCP_PRESET_AUTH.oauth }
>
export type McpPresetToken = Extract<
  McpPreset["auth"],
  { readonly type: typeof MCP_PRESET_AUTH.token }
>
export type McpPresetListResponse = Mapped<typeof mapPresetListValue>
export type McpTransport = Mapped<typeof mapTransport>
export type McpStdioTransport = Extract<McpTransport, { readonly type: typeof MCP_TRANSPORT.stdio }>
export type McpHttpTransport = Extract<McpTransport, { readonly type: typeof MCP_TRANSPORT.http }>
export type McpTool = Mapped<typeof mapTool>
export type McpEvent = Mapped<typeof mapEvent>
export type McpServer = Mapped<typeof mapServerValue>
export type McpServerListResponse = Mapped<typeof mapServerListValue>
export type McpPresetInstallResponse = Mapped<typeof mapPresetInstallValue>
export type McpOAuthStartResponse = Mapped<typeof mapOAuthStartValue>
export type GitHubConnectionState = Mapped<typeof mapGitHubConnectionStateValue>

export const mapServer = (server: typeof McpServerSchema.Type): McpServer => mapServerValue(server)
export const mapPresetInstall = (
  response: typeof McpPresetInstallResponseSchema.Type
): McpPresetInstallResponse => mapPresetInstallValue(response)
export const toMcpPresetList = (
  response: typeof McpPresetListResponseSchema.Type
): McpPresetListResponse => mapPresetListValue(response)
export const toMcpServerList = (
  response: typeof McpServerListResponseSchema.Type
): McpServerListResponse => mapServerListValue(response)
export const toMcpOAuthStart = (
  response: typeof McpOAuthStartResponseSchema.Type
): McpOAuthStartResponse => mapOAuthStartValue(response)
export const toGitHubConnectionState = (
  response: typeof GitHubConnectionStateSchema.Type
): GitHubConnectionState => mapGitHubConnectionStateValue(response)
