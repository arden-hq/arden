import { decoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { encodeSegment } from "../common/routes.js"
import {
  CONNECTION_EVENT_KIND,
  CONNECTION_EVENT_TYPE,
  ConnectionEventTypeSchema,
  ITEM_EVENT_TYPE,
  SetSignalEventEnabledRequestSchema,
  SIGNAL_CONNECTION_ID,
  SIGNAL_CONNECTION_KIND,
  SIGNAL_ERROR_KIND,
  SIGNAL_EVENT_SCOPE,
  SIGNAL_HEALTH_STATUS,
  SIGNAL_LAST_ERROR,
  SIGNAL_PAYLOAD_SHAPE,
  SIGNAL_SOURCE,
  SIGNAL_TIMESTAMP,
  SignalEventToggleResponseWireSchema,
  SignalPollTriggerResponseWireSchema,
  SignalSourceSchema,
  SignalsOverviewWireSchema,
  type ConnectionEventKind,
  type ConnectionEventType,
  type SetSignalEventEnabledRequest,
  type SignalConnectionId,
  type SignalConnectionKind,
  type SignalErrorKind,
  type SignalEventAccountOverrideWire,
  type SignalEventScopeWire,
  type SignalEventStatusWire,
  type SignalEventToggleResponseWire,
  type SignalHealthStatus,
  type SignalItemEventType,
  type SignalLastErrorWire,
  type SignalPayloadShape,
  type SignalPollTriggerResponseWire,
  type SignalSource,
  type SignalSourceStatusWire,
  type SignalsOverviewWire,
  type SignalTargetHealthWire,
  type SignalTimestampWire
} from "./schema.js"

export {
  CONNECTION_EVENT_KIND,
  CONNECTION_EVENT_TYPE,
  ITEM_EVENT_TYPE,
  SIGNAL_CONNECTION_ID,
  SIGNAL_CONNECTION_KIND,
  SIGNAL_ERROR_KIND,
  SIGNAL_EVENT_SCOPE,
  SIGNAL_HEALTH_STATUS,
  SIGNAL_LAST_ERROR,
  SIGNAL_PAYLOAD_SHAPE,
  SIGNAL_SOURCE,
  SIGNAL_TIMESTAMP
}

export type {
  ConnectionEventKind,
  ConnectionEventType,
  SetSignalEventEnabledRequest,
  SignalConnectionId,
  SignalConnectionKind,
  SignalErrorKind,
  SignalEventAccountOverrideWire,
  SignalEventScopeWire,
  SignalEventStatusWire,
  SignalEventToggleResponseWire,
  SignalHealthStatus,
  SignalItemEventType,
  SignalLastErrorWire,
  SignalPayloadShape,
  SignalPollTriggerResponseWire,
  SignalSource,
  SignalSourceStatusWire,
  SignalsOverviewWire,
  SignalTargetHealthWire,
  SignalTimestampWire
}

export interface SignalSourceSpec<S extends SignalSource = SignalSource> {
  readonly source: S
  readonly eventType: SignalItemEventType
  readonly connectionId: SignalConnectionId
  readonly connectionKind: SignalConnectionKind
  readonly label: string
  readonly brand: string
  readonly itemNoun: string
  readonly arrivedSentence: string
  readonly titleFieldLabel: string
  readonly senderFieldLabel: string
  readonly defaultEnabled: boolean
  readonly payloadShape: SignalPayloadShape
}

export const SIGNAL_SOURCES = {
  gmail: {
    source: "gmail",
    eventType: "email.received",
    connectionId: "gmail",
    connectionKind: "google",
    label: "Gmail",
    brand: "gmail",
    itemNoun: "Email",
    arrivedSentence: "An email arrived",
    titleFieldLabel: "Subject",
    senderFieldLabel: "From",
    defaultEnabled: true,
    payloadShape: "item"
  },
  calendar: {
    source: "calendar",
    eventType: "calendar.changed",
    connectionId: "calendar",
    connectionKind: "google",
    label: "Google Calendar",
    brand: "google-calendar",
    itemNoun: "Calendar change",
    arrivedSentence: "A calendar event changed",
    titleFieldLabel: "Title",
    senderFieldLabel: "Organizer",
    defaultEnabled: true,
    payloadShape: "calendar_event"
  },
  github: {
    source: "github",
    eventType: "github.received",
    connectionId: "github",
    connectionKind: "mcp_preset",
    label: "GitHub",
    brand: "github",
    itemNoun: "GitHub notification",
    arrivedSentence: "A GitHub notification arrived",
    titleFieldLabel: "Title",
    senderFieldLabel: "Repository",
    defaultEnabled: true,
    payloadShape: "item"
  },
  gitlab: {
    source: "gitlab",
    eventType: "gitlab.received",
    connectionId: "gitlab",
    connectionKind: "mcp_preset",
    label: "GitLab",
    brand: "gitlab",
    itemNoun: "GitLab to-do",
    arrivedSentence: "A GitLab to-do arrived",
    titleFieldLabel: "Title",
    senderFieldLabel: "Project",
    defaultEnabled: true,
    payloadShape: "item"
  },
  linear: {
    source: "linear",
    eventType: "linear.received",
    connectionId: "linear",
    connectionKind: "mcp_preset",
    label: "Linear",
    brand: "linear",
    itemNoun: "Linear notification",
    arrivedSentence: "A Linear notification arrived",
    titleFieldLabel: "Title",
    senderFieldLabel: "Actor",
    defaultEnabled: true,
    payloadShape: "item"
  },
  sentry: {
    source: "sentry",
    eventType: "sentry.received",
    connectionId: "sentry",
    connectionKind: "mcp_preset",
    label: "Sentry",
    brand: "sentry",
    itemNoun: "Sentry issue",
    arrivedSentence: "A Sentry issue arrived",
    titleFieldLabel: "Issue",
    senderFieldLabel: "Project",
    defaultEnabled: true,
    payloadShape: "item"
  },
  vercel: {
    source: "vercel",
    eventType: "vercel.received",
    connectionId: "vercel",
    connectionKind: "mcp_preset",
    label: "Vercel",
    brand: "vercel",
    itemNoun: "Vercel deployment",
    arrivedSentence: "A Vercel deployment finished",
    titleFieldLabel: "Deployment",
    senderFieldLabel: "Project",
    defaultEnabled: true,
    payloadShape: "item"
  },
  stripe: {
    source: "stripe",
    eventType: "stripe.received",
    connectionId: "stripe",
    connectionKind: "mcp_preset",
    label: "Stripe",
    brand: "stripe",
    itemNoun: "Stripe event",
    arrivedSentence: "A Stripe event arrived",
    titleFieldLabel: "Event",
    senderFieldLabel: "Event type",
    defaultEnabled: true,
    payloadShape: "item"
  },
  imessage: {
    source: "imessage",
    eventType: "imessage.received",
    connectionId: "apple_messages",
    connectionKind: "native",
    label: "Apple Messages",
    brand: "apple-messages",
    itemNoun: "iMessage",
    arrivedSentence: "An iMessage arrived",
    titleFieldLabel: "Chat",
    senderFieldLabel: "From",
    defaultEnabled: false,
    payloadShape: "item"
  }
} as const satisfies { readonly [S in SignalSource]: SignalSourceSpec<S> }

export const SIGNAL_SOURCE_IDS = Object.keys(SIGNAL_SOURCES) as ReadonlyArray<SignalSource>

export const isSignalSource = (source: string): source is SignalSource =>
  Object.hasOwn(SIGNAL_SOURCES, source)

export const signalSourceLabel = (source: string): string =>
  isSignalSource(source) ? SIGNAL_SOURCES[source].label : source

export const signalSourceBrand = (source: string): string =>
  isSignalSource(source) ? SIGNAL_SOURCES[source].brand : source

export interface ConnectionEventSpec<T extends ConnectionEventType = ConnectionEventType> {
  readonly eventType: T
  readonly connectionId: SignalConnectionId
  readonly connectionKind: SignalConnectionKind
  readonly signalSource: SignalSource
  readonly kind: ConnectionEventKind
  readonly defaultEnabled: boolean
}

export const CONNECTION_EVENTS = {
  "email.received": {
    eventType: "email.received",
    connectionId: "gmail",
    connectionKind: "google",
    signalSource: "gmail",
    kind: "item",
    defaultEnabled: true
  },
  "calendar.changed": {
    eventType: "calendar.changed",
    connectionId: "calendar",
    connectionKind: "google",
    signalSource: "calendar",
    kind: "item",
    defaultEnabled: true
  },
  event_approaching: {
    eventType: "event_approaching",
    connectionId: "calendar",
    connectionKind: "google",
    signalSource: "calendar",
    kind: "clock",
    defaultEnabled: true
  },
  event_ended: {
    eventType: "event_ended",
    connectionId: "calendar",
    connectionKind: "google",
    signalSource: "calendar",
    kind: "clock",
    defaultEnabled: true
  },
  "github.received": {
    eventType: "github.received",
    connectionId: "github",
    connectionKind: "mcp_preset",
    signalSource: "github",
    kind: "item",
    defaultEnabled: true
  },
  "gitlab.received": {
    eventType: "gitlab.received",
    connectionId: "gitlab",
    connectionKind: "mcp_preset",
    signalSource: "gitlab",
    kind: "item",
    defaultEnabled: true
  },
  "linear.received": {
    eventType: "linear.received",
    connectionId: "linear",
    connectionKind: "mcp_preset",
    signalSource: "linear",
    kind: "item",
    defaultEnabled: true
  },
  "sentry.received": {
    eventType: "sentry.received",
    connectionId: "sentry",
    connectionKind: "mcp_preset",
    signalSource: "sentry",
    kind: "item",
    defaultEnabled: true
  },
  "vercel.received": {
    eventType: "vercel.received",
    connectionId: "vercel",
    connectionKind: "mcp_preset",
    signalSource: "vercel",
    kind: "item",
    defaultEnabled: true
  },
  "stripe.received": {
    eventType: "stripe.received",
    connectionId: "stripe",
    connectionKind: "mcp_preset",
    signalSource: "stripe",
    kind: "item",
    defaultEnabled: true
  },
  "imessage.received": {
    eventType: "imessage.received",
    connectionId: "apple_messages",
    connectionKind: "native",
    signalSource: "imessage",
    kind: "item",
    defaultEnabled: false
  }
} as const satisfies { readonly [T in ConnectionEventType]: ConnectionEventSpec<T> }

export const CONNECTION_EVENT_TYPES = Object.keys(
  CONNECTION_EVENTS
) as ReadonlyArray<ConnectionEventType>

export const isConnectionEventType = (value: string): value is ConnectionEventType =>
  Object.hasOwn(CONNECTION_EVENTS, value)

export const GLOBAL_EVENT_ACCOUNT = "*" as const

const SOURCE_BY_EVENT_TYPE = new Map<string, SignalSource>(
  SIGNAL_SOURCE_IDS.map((source) => [SIGNAL_SOURCES[source].eventType, source])
)

export const signalSourceByEventType = (eventType: string): SignalSource | undefined =>
  SOURCE_BY_EVENT_TYPE.get(eventType)

export const signalSourceSpecByEventType = (eventType: string): SignalSourceSpec | undefined => {
  const source = signalSourceByEventType(eventType)
  return source === undefined ? undefined : SIGNAL_SOURCES[source]
}

export const signalRoutes = {
  overview: "/signals",
  eventEnabled: routeFor(
    ConnectionEventTypeSchema,
    (eventType) => `/signals/events/${encodeSegment(eventType)}/enabled`,
    "Invalid signal event route"
  ),
  pollSource: routeFor(
    SignalSourceSchema,
    (source) => `/signals/sources/${encodeSegment(source)}/poll`,
    "Invalid signal source route"
  )
} as const

export const signalDecoders = {
  overview: decoderFor(SignalsOverviewWireSchema, "Invalid signals overview"),
  eventToggle: decoderFor(SignalEventToggleResponseWireSchema, "Invalid signal event update"),
  pollTrigger: decoderFor(SignalPollTriggerResponseWireSchema, "Invalid signal poll trigger")
} as const

export const signalRequests = {
  setEventEnabled: strictEncoderFor(
    SetSignalEventEnabledRequestSchema,
    "Invalid signal event update request"
  )
} as const
