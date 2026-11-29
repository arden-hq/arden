import { Schema } from "effect"

export const RELAY_PRESENCE = { online: "online", offline: "offline", unseen: "unseen" } as const
export const RELAY_PAIR_REQUEST = { none: "none", waiting: "waiting" } as const
export const RELAY_CONNECTION = {
  off: "off",
  unavailable: "unavailable",
  idle: "idle",
  connecting: "connecting",
  connected: "connected"
} as const
export const RELAY_SETTING = {
  enabled: "enabled",
  relay_url: "relay_url",
  keep_awake: "keep_awake"
} as const

const Dev = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/))

const RelayConnectionSchema = Schema.Literals(Object.values(RELAY_CONNECTION))

const RelayDevicePresenceSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal(RELAY_PRESENCE.online) }),
  Schema.Struct({ state: Schema.Literal(RELAY_PRESENCE.offline), last_seen_at: Schema.String }),
  Schema.Struct({ state: Schema.Literal(RELAY_PRESENCE.unseen) })
])

const RelayDeviceSchema = Schema.Struct({
  dev: Schema.String,
  name: Schema.String,
  added_at: Schema.String,
  presence: RelayDevicePresenceSchema
})

const RelayPairRequestStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RELAY_PAIR_REQUEST.none) }),
  Schema.Struct({
    kind: Schema.Literal(RELAY_PAIR_REQUEST.waiting),
    dev: Schema.String,
    name: Schema.String,
    code: Schema.String
  })
])

export const RelayStatusSchema = Schema.Struct({
  connection: RelayConnectionSchema,
  enabled: Schema.Boolean,
  relay_url: Schema.String,
  keep_awake: Schema.Boolean,
  keeping_awake: Schema.Number,
  pair_request: RelayPairRequestStateSchema,
  devices: Schema.Array(RelayDeviceSchema)
})

export const RelayPairOfferSchema = Schema.Struct({
  link: Schema.String,
  expires_at: Schema.String
})

export type RelayConnection = typeof RelayConnectionSchema.Type
export type RelayDevicePresence = typeof RelayDevicePresenceSchema.Type
export type RelayDevice = typeof RelayDeviceSchema.Type
export type RelayPairRequestState = typeof RelayPairRequestStateSchema.Type
export type RelayStatus = typeof RelayStatusSchema.Type
export type RelayPairOffer = typeof RelayPairOfferSchema.Type

export const RelayPairDecisionSchema = Schema.Struct({
  dev: Dev,
  allow: Schema.Boolean
})

export const RelaySettingsPatchSchema = Schema.Union([
  Schema.Struct({ setting: Schema.Literal(RELAY_SETTING.enabled), enabled: Schema.Boolean }),
  Schema.Struct({
    setting: Schema.Literal(RELAY_SETTING.relay_url),
    relay_url: Schema.String.check(Schema.isPattern(/^wss?:\/\/\S+$/))
  }),
  Schema.Struct({ setting: Schema.Literal(RELAY_SETTING.keep_awake), keep_awake: Schema.Boolean })
])
