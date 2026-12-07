import { APPLE_APPS_ROUTES } from "@arden-hq/protocol/apple-apps"
import {
  AppleAppModesUpdateSchema,
  AppleAppsStateWireSchema
} from "@arden-hq/protocol/effect/apple-apps"
import {
  GoogleAccountIdSchema,
  GoogleAccountListWireSchema,
  GoogleClientConfiguredSchema,
  GoogleClientReplacementSchema,
  GoogleDisconnectReceiptWireSchema,
  GoogleGrantSchema,
  GoogleOAuthCancelWireSchema,
  GoogleOAuthClientSchema,
  GoogleOAuthStartWireSchema,
  GoogleServiceIdSchema
} from "@arden-hq/protocol/effect/google"
import type { GoogleOAuthStartResponse } from "@arden-hq/protocol/google"
import {
  GitHubConnectionStateSchema,
  GitHubConnectRequestSchema,
  GitHubReadOnlyRequestSchema,
  McpCreateServerRequestSchema,
  McpOAuthStartResponseSchema,
  McpOfferDeclineRequestSchema,
  McpOfferDeclineResponseSchema,
  McpOfferListSchema,
  McpPresetIdSchema,
  McpPresetInstallResponseSchema,
  McpPresetListResponseSchema,
  McpServerListResponseSchema,
  McpServerNameSchema,
  McpServerRemovalSchema,
  McpServerSchema,
  McpSetEnabledRequestSchema,
  McpUpdateServerRequestSchema
} from "@arden-hq/protocol/effect/mcp"
import {
  RelayPairDecisionSchema,
  RelayPairOfferSchema,
  RelaySettingsPatchSchema,
  RelayStatusSchema
} from "@arden-hq/protocol/effect/relay"
import {
  ConnectionEventTypeSchema,
  SetSignalEventEnabledRequestSchema,
  SignalEventToggleResponseWireSchema,
  SignalPollTriggerResponseWireSchema,
  SignalSourceSchema,
  SignalsOverviewWireSchema
} from "@arden-hq/protocol/effect/signals"
import {
  MarketplaceSkillInstallInputSchema,
  MarketplaceSkillListResponseSchema,
  MarketplaceSkillSearchQuerySchema,
  SetSkillEnabledInputSchema,
  SkillContentSchema,
  SkillInstallReceiptSchema,
  SkillListResponseSchema,
  SkillNameSchema,
  SkillRemoveReceiptSchema,
  SkillToggleReceiptSchema
} from "@arden-hq/protocol/effect/skills"
import { SIGNAL_EVENT_SCOPE } from "@arden-hq/protocol/signals"
import {
  GITHUB_CONNECTION,
  MCP_PRESET_AUTH,
  MCP_TRANSPORT,
  type GitHubConnectionState,
  type McpServer
} from "@arden-hq/protocol/mcp"
import { errorMessage } from "@arden-hq/std/errors"
import { Effect, Schema } from "effect"
import { GOOGLE_CONNECTION_REASON, type GoogleConnectionError } from "../../google/errors.js"
import { GoogleConnections } from "../../google/service.js"
import { MCP_ERROR_REASON, type McpConnectionError } from "../../mcp/errors.js"
import { mcpPresetCatalog } from "../../mcp/presets.js"
import { McpConnections } from "../../mcp/service.js"
import {
  CAPABILITY_OFFER_DECLINE,
  CapabilityOfferStore
} from "../../persistence/capability-offers/store.js"
import { RelayService } from "../../relay/service.js"
import { SignalsService, type SignalServiceError } from "../../signals/control.js"
import { SkillCatalog } from "../../skills/service.js"
import {
  forbidden,
  httpError,
  notFound,
  serviceUnavailable,
  storeErrorToHttp,
  StoreInvalid
} from "../errors.js"
import { LOCAL_CALLER, LocalCaller } from "../middleware/local-only.js"
import { defineRoutes } from "../route.js"

const OFFER_OPEN = "open" as const

const mcpError = (error: McpConnectionError) => {
  if (error.reason === MCP_ERROR_REASON.authRequired)
    return new StoreInvalid({ detail: error.message })
  if (error.reason === MCP_ERROR_REASON.rejected) return httpError(422, { detail: error.message })
  if (error.reason === MCP_ERROR_REASON.notSetUp || error.reason === MCP_ERROR_REASON.unavailable)
    return httpError(503, { detail: error.message })
  return storeErrorToHttp({ reason: error.reason, message: error.message })
}

const logMcpFailure = (error: McpConnectionError) =>
  error.reason === MCP_ERROR_REASON.notSetUp ||
  error.reason === MCP_ERROR_REASON.unavailable ||
  error.reason === MCP_ERROR_REASON.storage
    ? Effect.logWarning("MCP request failed").pipe(
        Effect.annotateLogs({
          operation: error.operation,
          reason: error.reason,
          message: error.message,
          cause: errorMessage(error.cause, "none")
        })
      )
    : Effect.void

const mcpToHttp = <A>(effect: Effect.Effect<A, McpConnectionError>) =>
  effect.pipe(Effect.tapError(logMcpFailure), Effect.mapError(mcpError))

const transportResponse = (transport: McpServer["transport"]) =>
  transport.type === MCP_TRANSPORT.stdio
    ? {
        type: transport.type,
        command: transport.command,
        args: [...transport.args],
        environment_keys: [...transport.environmentKeys],
        cwd: transport.cwd
      }
    : {
        type: transport.type,
        url: transport.url,
        auth: transport.auth,
        header_keys: [...transport.headerKeys]
      }

const githubResponse = (state: GitHubConnectionState) => ({
  connection:
    state.connection.kind === GITHUB_CONNECTION.connected
      ? {
          kind: state.connection.kind,
          read_only: state.connection.readOnly,
          source: state.connection.source
        }
      : state.connection
})

const serverResponse = (server: McpServer) => ({
  name: server.name,
  preset: server.preset,
  enabled: server.enabled,
  status: server.status,
  detail: server.detail,
  diagnostics: server.diagnostics,
  account: server.account,
  transport: transportResponse(server.transport),
  tools: server.tools.map((tool) => ({
    name: tool.name,
    full_name: tool.fullName,
    title: tool.title,
    description: tool.description
  })),
  events: server.events.map((event) => ({
    name: event.name,
    description: event.description,
    delivery: [...event.delivery],
    input_schema: event.inputSchema
  }))
})

const googleError = (error: GoogleConnectionError) => {
  const detail = error.message.trim()
  if (
    error.reason === GOOGLE_CONNECTION_REASON.accessDenied ||
    error.reason === GOOGLE_CONNECTION_REASON.authRequired ||
    error.reason === GOOGLE_CONNECTION_REASON.invalidResponse
  )
    return new StoreInvalid(detail.length > 0 ? { detail } : {})
  if (
    error.reason === GOOGLE_CONNECTION_REASON.notConfigured ||
    error.reason === GOOGLE_CONNECTION_REASON.provider
  )
    return serviceUnavailable(detail.length > 0 ? { detail } : undefined)
  return storeErrorToHttp({ reason: error.reason, message: error.message })
}

const googleOAuthResponse = (response: GoogleOAuthStartResponse) => ({
  service: response.service,
  authorization_url: response.authorizationUrl,
  expires_at: response.expiresAt,
  status: response.status
})

const signalError = (error: SignalServiceError) =>
  error.reason === "unavailable"
    ? serviceUnavailable(error.message)
    : storeErrorToHttp({ reason: "storage", message: error.message })

const mcpName = { name: McpServerNameSchema }
const skillName = { name: SkillNameSchema }
const appleAppsQuery = Schema.Struct({
  refresh: Schema.optionalKey(Schema.Literals(["1", "true", "0", "false"]))
})

export const integrationRoutes = defineRoutes(
  Effect.gen(function* () {
    const mcp = yield* McpConnections
    const offers = yield* CapabilityOfferStore
    const google = yield* GoogleConnections
    const relay = yield* RelayService
    const signals = yield* SignalsService
    const skills = yield* SkillCatalog
    const listOffers = Effect.fn("McpRoutes.listOffers")(function* (sessionId: string) {
      if ((yield* LocalCaller) !== LOCAL_CALLER.desktop) return yield* forbidden()
      const rows = yield* offers.list(sessionId)
      return {
        offers: rows.map((row) => ({
          tool_call_id: row.toolCallId,
          outcome: row.outcome ?? OFFER_OPEN,
          offered_at: row.offeredAt
        }))
      }
    })
    const declineOffer = Effect.fn("McpRoutes.declineOffer")(function* (
      payload: typeof McpOfferDeclineRequestSchema.Type
    ) {
      if ((yield* LocalCaller) !== LOCAL_CALLER.desktop) return yield* forbidden()
      const result = yield* offers.decline({
        sessionId: payload.session_id,
        toolCallId: payload.tool_call_id
      })
      if (result === CAPABILITY_OFFER_DECLINE.unknown) return yield* notFound()
      return { outcome: result }
    })
    return { mcp, listOffers, declineOffer, google, relay, signals, skills }
  }),
  (r) => [
    r.get("/mcp/presets", { success: McpPresetListResponseSchema }, () =>
      Effect.succeed({
        presets: mcpPresetCatalog().map((preset) => ({
          id: preset.id,
          title: preset.title,
          description: preset.description,
          setup_url: preset.setupUrl,
          servers: preset.servers,
          auth:
            preset.auth.type === MCP_PRESET_AUTH.token
              ? { type: preset.auth.type }
              : {
                  type: preset.auth.type,
                  client_type: preset.auth.clientType,
                  scopes: preset.auth.scopes
                }
        }))
      })
    ),
    r.post(
      "/mcp/presets/:presetId/install",
      { success: McpPresetInstallResponseSchema, params: { presetId: McpPresetIdSchema } },
      ({ params }, { mcp }) =>
        mcpToHttp(mcp.installPreset(params.presetId)).pipe(
          Effect.map((servers) => ({
            preset_id: params.presetId,
            servers: servers.map(serverResponse)
          }))
        )
    ),
    r.get("/mcp/servers", { success: McpServerListResponseSchema }, (_req, { mcp }) =>
      mcp.snapshot().pipe(Effect.map((servers) => ({ servers: servers.map(serverResponse) })))
    ),
    r.post(
      "/mcp/servers",
      { success: McpServerSchema, payload: McpCreateServerRequestSchema },
      ({ payload }, { mcp }) => mcpToHttp(mcp.create(payload)).pipe(Effect.map(serverResponse))
    ),
    r.put(
      "/mcp/servers/:name",
      { success: McpServerSchema, params: mcpName, payload: McpUpdateServerRequestSchema },
      ({ params, payload }, { mcp }) =>
        mcpToHttp(mcp.update(params.name, payload)).pipe(Effect.map(serverResponse))
    ),
    r.put(
      "/mcp/servers/:name/enabled",
      { success: McpServerSchema, params: mcpName, payload: McpSetEnabledRequestSchema },
      ({ params, payload }, { mcp }) =>
        mcpToHttp(mcp.setEnabled(params.name, payload.enabled)).pipe(Effect.map(serverResponse))
    ),
    r.post(
      "/mcp/servers/:name/reconnect",
      { success: McpServerSchema, params: mcpName },
      ({ params }, { mcp }) =>
        mcpToHttp(mcp.reconnect(params.name)).pipe(Effect.map(serverResponse))
    ),
    r.post(
      "/mcp/servers/:name/oauth",
      { success: McpOAuthStartResponseSchema, params: mcpName },
      ({ params }, { mcp }) => mcpToHttp(mcp.startOAuth(params.name))
    ),
    r.delete(
      "/mcp/servers/:name",
      { success: McpServerRemovalSchema, params: mcpName },
      ({ params }, { mcp }) =>
        mcpToHttp(mcp.remove(params.name)).pipe(
          Effect.as({ status: "removed" as const, name: params.name })
        )
    ),
    r.post(
      "/mcp/offers/decline",
      { success: McpOfferDeclineResponseSchema, payload: McpOfferDeclineRequestSchema },
      ({ payload }, { declineOffer }) => declineOffer(payload)
    ),
    r.get(
      "/mcp/offers/:sessionId",
      { success: McpOfferListSchema, params: { sessionId: Schema.NonEmptyString } },
      ({ params }, { listOffers }) => listOffers(params.sessionId)
    ),
    r.get("/mcp/github", { success: GitHubConnectionStateSchema }, (_req, { mcp }) =>
      mcpToHttp(mcp.github.state()).pipe(Effect.map(githubResponse))
    ),
    r.post(
      "/mcp/github/connect",
      { success: GitHubConnectionStateSchema, payload: GitHubConnectRequestSchema },
      ({ payload }, { mcp }) =>
        mcpToHttp(mcp.github.connect(payload)).pipe(Effect.map(githubResponse))
    ),
    r.put(
      "/mcp/github/read-only",
      { success: GitHubConnectionStateSchema, payload: GitHubReadOnlyRequestSchema },
      ({ payload }, { mcp }) =>
        mcpToHttp(mcp.github.setReadOnly(payload.read_only)).pipe(Effect.map(githubResponse))
    ),
    r.delete("/mcp/github", { success: GitHubConnectionStateSchema }, (_req, { mcp }) =>
      mcpToHttp(mcp.github.disconnect()).pipe(Effect.map(githubResponse))
    ),
    r.get(
      APPLE_APPS_ROUTES.state,
      { success: AppleAppsStateWireSchema, query: appleAppsQuery },
      ({ query }, { mcp }) =>
        mcpToHttp(
          mcp.appleApps.state({ refresh: query.refresh === "1" || query.refresh === "true" })
        )
    ),
    r.put(
      APPLE_APPS_ROUTES.modes,
      { success: AppleAppsStateWireSchema, payload: AppleAppModesUpdateSchema },
      ({ payload }, { mcp }) => mcpToHttp(mcp.appleApps.updateModes(payload))
    ),
    r.delete("/google/oauth", { success: GoogleOAuthCancelWireSchema }, (_req, { google }) =>
      google.cancelOAuth().pipe(Effect.mapError(googleError))
    ),
    r.post(
      "/google/client/replacement",
      {
        success: GoogleClientReplacementSchema,
        payload: Schema.Struct({ disconnectAccounts: Schema.Boolean })
      },
      ({ payload }, { google }) =>
        google
          .prepareClientReplacement(payload.disconnectAccounts)
          .pipe(Effect.mapError(googleError))
    ),
    r.post(
      "/google/client",
      { success: GoogleClientConfiguredSchema, payload: GoogleOAuthClientSchema },
      ({ payload }, { google }) =>
        google.configureClient(payload).pipe(Effect.mapError(googleError))
    ),
    r.get("/google/accounts", { success: GoogleAccountListWireSchema }, (_req, { google }) =>
      google.list().pipe(
        Effect.map((response) => ({
          oauth_configured: response.oauthConfigured,
          pending_oauth: response.pendingOAuth,
          accounts: response.accounts.map((account) => ({
            id: account.id,
            email: account.email,
            authorizations: account.authorizations.map((authorization) => ({
              service: authorization.service,
              scopes: authorization.scopes,
              status: authorization.status
            }))
          }))
        }))
      )
    ),
    r.post(
      "/google/:service/oauth",
      { success: GoogleOAuthStartWireSchema, params: { service: GoogleServiceIdSchema } },
      ({ params }, { google }) =>
        google
          .startOAuth(params.service)
          .pipe(Effect.map(googleOAuthResponse), Effect.mapError(googleError))
    ),
    r.post(
      "/google/accounts/:accountId/grants/:grant",
      {
        success: GoogleOAuthStartWireSchema,
        params: { accountId: GoogleAccountIdSchema, grant: GoogleGrantSchema }
      },
      ({ params }, { google }) =>
        google
          .startGrantOAuth(params.grant, params.accountId)
          .pipe(Effect.map(googleOAuthResponse), Effect.mapError(googleError))
    ),
    r.delete(
      "/google/:service/accounts/:accountId",
      {
        success: GoogleDisconnectReceiptWireSchema,
        params: { service: GoogleServiceIdSchema, accountId: GoogleAccountIdSchema }
      },
      ({ params }, { google }) =>
        google.disconnect(params.service, params.accountId).pipe(
          Effect.map((response) => ({
            status: response.status,
            service: response.service,
            account_id: response.accountId
          })),
          Effect.mapError(googleError)
        )
    ),
    r.get("/relay", { success: RelayStatusSchema }, (_req, { relay }) => relay.status()),
    r.post("/relay/pair", { success: RelayPairOfferSchema }, (_req, { relay }) => relay.pair()),
    r.post(
      "/relay/pair/decision",
      { success: RelayStatusSchema, payload: RelayPairDecisionSchema },
      ({ payload }, { relay }) => relay.decide(payload)
    ),
    r.delete(
      "/relay/devices/:dev",
      { success: RelayStatusSchema, params: { dev: Schema.NonEmptyString } },
      ({ params }, { relay }) => relay.remove(params.dev)
    ),
    r.patch(
      "/relay/settings",
      { success: RelayStatusSchema, payload: RelaySettingsPatchSchema },
      ({ payload }, { relay }) => relay.updateSettings(payload)
    ),
    r.get("/signals", { success: SignalsOverviewWireSchema }, (_req, { signals }) =>
      signals.overview().pipe(Effect.mapError(signalError))
    ),
    r.put(
      "/signals/events/:eventType/enabled",
      {
        success: SignalEventToggleResponseWireSchema,
        params: { eventType: ConnectionEventTypeSchema },
        payload: SetSignalEventEnabledRequestSchema
      },
      ({ params, payload }, { signals }) =>
        signals
          .setEventEnabled({
            eventType: params.eventType,
            account:
              payload.scope.kind === SIGNAL_EVENT_SCOPE.account ? payload.scope.account : undefined,
            enabled: payload.enabled
          })
          .pipe(Effect.mapError(signalError))
    ),
    r.post(
      "/signals/sources/:source/poll",
      {
        success: SignalPollTriggerResponseWireSchema,
        params: { source: SignalSourceSchema }
      },
      ({ params }, { signals }) =>
        signals.triggerPoll(params.source).pipe(Effect.mapError(signalError))
    ),
    r.get("/skills", { success: SkillListResponseSchema }, (_req, { skills }) =>
      skills.list().pipe(Effect.map((items) => ({ skills: items })))
    ),
    r.get(
      "/skills/marketplace/popular",
      { success: MarketplaceSkillListResponseSchema },
      (_req, { skills }) =>
        skills.marketplacePopular().pipe(Effect.map((items) => ({ skills: items })))
    ),
    r.get(
      "/skills/marketplace/search",
      { success: MarketplaceSkillListResponseSchema, query: MarketplaceSkillSearchQuerySchema },
      ({ query }, { skills }) =>
        skills.marketplaceSearch(query.q).pipe(Effect.map((items) => ({ skills: items })))
    ),
    r.post(
      "/skills/marketplace/install",
      { success: SkillInstallReceiptSchema, payload: MarketplaceSkillInstallInputSchema },
      ({ payload }, { skills }) => skills.installMarketplace(payload.id)
    ),
    r.get(
      "/skills/:name/content",
      { success: SkillContentSchema, params: skillName },
      ({ params }, { skills }) => skills.content(params.name)
    ),
    r.patch(
      "/skills/:name",
      { success: SkillToggleReceiptSchema, params: skillName, payload: SetSkillEnabledInputSchema },
      ({ params, payload }, { skills }) => skills.setEnabled(params.name, payload.enabled)
    ),
    r.delete(
      "/skills/:name",
      { success: SkillRemoveReceiptSchema, params: skillName },
      ({ params }, { skills }) => skills.remove(params.name)
    )
  ]
)
