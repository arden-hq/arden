import { Schema } from "effect"

export const SIGNAL_SOURCE = {
  gmail: "gmail",
  calendar: "calendar",
  github: "github",
  gitlab: "gitlab",
  linear: "linear",
  sentry: "sentry",
  vercel: "vercel",
  stripe: "stripe",
  imessage: "imessage"
} as const

export type SignalSource = (typeof SIGNAL_SOURCE)[keyof typeof SIGNAL_SOURCE]

export const SIGNAL_CONNECTION_KIND = {
  google: "google",
  mcpPreset: "mcp_preset",
  native: "native"
} as const

export type SignalConnectionKind =
  (typeof SIGNAL_CONNECTION_KIND)[keyof typeof SIGNAL_CONNECTION_KIND]

export const SIGNAL_CONNECTION_ID = {
  gmail: "gmail",
  calendar: "calendar",
  github: "github",
  gitlab: "gitlab",
  linear: "linear",
  sentry: "sentry",
  vercel: "vercel",
  stripe: "stripe",
  appleMessages: "apple_messages"
} as const

export type SignalConnectionId = (typeof SIGNAL_CONNECTION_ID)[keyof typeof SIGNAL_CONNECTION_ID]

export const SIGNAL_PAYLOAD_SHAPE = {
  item: "item",
  calendarEvent: "calendar_event"
} as const

export type SignalPayloadShape = (typeof SIGNAL_PAYLOAD_SHAPE)[keyof typeof SIGNAL_PAYLOAD_SHAPE]

export const ITEM_EVENT_TYPE = {
  emailReceived: "email.received",
  calendarChanged: "calendar.changed",
  githubReceived: "github.received",
  gitlabReceived: "gitlab.received",
  linearReceived: "linear.received",
  sentryReceived: "sentry.received",
  vercelReceived: "vercel.received",
  stripeReceived: "stripe.received",
  imessageReceived: "imessage.received"
} as const

export type SignalItemEventType = (typeof ITEM_EVENT_TYPE)[keyof typeof ITEM_EVENT_TYPE]

export const CONNECTION_EVENT_KIND = {
  item: "item",
  clock: "clock"
} as const

export type ConnectionEventKind = (typeof CONNECTION_EVENT_KIND)[keyof typeof CONNECTION_EVENT_KIND]

export const CONNECTION_EVENT_TYPE = {
  ...ITEM_EVENT_TYPE,
  eventApproaching: "event_approaching",
  eventEnded: "event_ended"
} as const

export type ConnectionEventType = (typeof CONNECTION_EVENT_TYPE)[keyof typeof CONNECTION_EVENT_TYPE]

export const SIGNAL_ERROR_KIND = {
  auth: "auth",
  permission: "permission",
  rateLimit: "rate_limit",
  network: "network",
  timeout: "timeout",
  parse: "parse",
  unavailable: "unavailable"
} as const

export type SignalErrorKind = (typeof SIGNAL_ERROR_KIND)[keyof typeof SIGNAL_ERROR_KIND]

export const SIGNAL_HEALTH_STATUS = {
  healthy: "healthy",
  degraded: "degraded",
  authRequired: "auth_required",
  permissionRequired: "permission_required",
  paused: "paused",
  disconnected: "disconnected",
  idle: "idle"
} as const

export type SignalHealthStatus = (typeof SIGNAL_HEALTH_STATUS)[keyof typeof SIGNAL_HEALTH_STATUS]

export const SIGNAL_TIMESTAMP = {
  none: "none",
  at: "at"
} as const

export const SIGNAL_LAST_ERROR = {
  none: "none",
  error: "error"
} as const

export const SIGNAL_EVENT_SCOPE = {
  all: "all",
  account: "account"
} as const

export const SignalSourceSchema = Schema.Literals(Object.values(SIGNAL_SOURCE))
export const SignalConnectionIdSchema = Schema.Literals(Object.values(SIGNAL_CONNECTION_ID))
export const ConnectionEventKindSchema = Schema.Literals(Object.values(CONNECTION_EVENT_KIND))
export const ConnectionEventTypeSchema = Schema.Literals(Object.values(CONNECTION_EVENT_TYPE))
export const SignalErrorKindSchema = Schema.Literals(Object.values(SIGNAL_ERROR_KIND))
export const SignalHealthStatusSchema = Schema.Literals(Object.values(SIGNAL_HEALTH_STATUS))

export const SignalTimestampSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SIGNAL_TIMESTAMP.none) }),
  Schema.Struct({ kind: Schema.Literal(SIGNAL_TIMESTAMP.at), at: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

export type SignalTimestampWire = typeof SignalTimestampSchema.Type

export const SignalLastErrorSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SIGNAL_LAST_ERROR.none) }),
  Schema.Struct({
    kind: Schema.Literal(SIGNAL_LAST_ERROR.error),
    error_kind: SignalErrorKindSchema,
    message: Schema.String
  })
]).pipe(Schema.toTaggedUnion("kind"))

export type SignalLastErrorWire = typeof SignalLastErrorSchema.Type

export const SignalEventScopeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SIGNAL_EVENT_SCOPE.all) }),
  Schema.Struct({
    kind: Schema.Literal(SIGNAL_EVENT_SCOPE.account),
    account: Schema.NonEmptyString.check(Schema.isMaxLength(256))
  })
]).pipe(Schema.toTaggedUnion("kind"))

export type SignalEventScopeWire = typeof SignalEventScopeSchema.Type

export const SignalTargetHealthWireSchema = Schema.Struct({
  account: Schema.NonEmptyString,
  status: SignalHealthStatusSchema,
  last_fetched: SignalTimestampSchema,
  polled: SignalTimestampSchema,
  next_poll: SignalTimestampSchema,
  consecutive_failures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  last_error: SignalLastErrorSchema
})

export type SignalTargetHealthWire = typeof SignalTargetHealthWireSchema.Type

export const SignalSourceStatusWireSchema = Schema.Struct({
  source: SignalSourceSchema,
  connection_id: SignalConnectionIdSchema,
  label: Schema.String,
  brand: Schema.String,
  connected: Schema.Boolean,
  active: Schema.Boolean,
  status: SignalHealthStatusSchema,
  last_fetched: SignalTimestampSchema,
  next_poll: SignalTimestampSchema,
  consecutive_failures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  last_error: SignalLastErrorSchema,
  targets: Schema.Array(SignalTargetHealthWireSchema)
})

export type SignalSourceStatusWire = typeof SignalSourceStatusWireSchema.Type

export const SignalEventAccountOverrideWireSchema = Schema.Struct({
  account: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  updated_at: Schema.String
})

export type SignalEventAccountOverrideWire = typeof SignalEventAccountOverrideWireSchema.Type

export const SignalEventStatusWireSchema = Schema.Struct({
  event_type: ConnectionEventTypeSchema,
  connection_id: SignalConnectionIdSchema,
  signal_source: SignalSourceSchema,
  kind: ConnectionEventKindSchema,
  label: Schema.String,
  enabled: Schema.Boolean,
  default_enabled: Schema.Boolean,
  available: Schema.Boolean,
  updated: SignalTimestampSchema,
  account_overrides: Schema.Array(SignalEventAccountOverrideWireSchema)
})

export type SignalEventStatusWire = typeof SignalEventStatusWireSchema.Type

export const SignalsOverviewWireSchema = Schema.Struct({
  sources: Schema.Array(SignalSourceStatusWireSchema),
  events: Schema.Array(SignalEventStatusWireSchema)
})

export type SignalsOverviewWire = typeof SignalsOverviewWireSchema.Type

export const SetSignalEventEnabledRequestSchema = Schema.Struct({
  enabled: Schema.Boolean,
  scope: SignalEventScopeSchema
})

export type SetSignalEventEnabledRequest = typeof SetSignalEventEnabledRequestSchema.Type

export const SignalEventToggleResponseWireSchema = Schema.Struct({
  event: SignalEventStatusWireSchema,
  source: SignalSourceStatusWireSchema
})

export type SignalEventToggleResponseWire = typeof SignalEventToggleResponseWireSchema.Type

export const SignalPollTriggerResponseWireSchema = Schema.Struct({
  source: SignalSourceSchema,
  scheduled: Schema.Boolean
})

export type SignalPollTriggerResponseWire = typeof SignalPollTriggerResponseWireSchema.Type
