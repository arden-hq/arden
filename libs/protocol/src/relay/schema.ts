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

export type RelayConnection = (typeof RELAY_CONNECTION)[keyof typeof RELAY_CONNECTION]

export type RelayDevicePresence =
  | { readonly state: typeof RELAY_PRESENCE.online }
  | { readonly state: typeof RELAY_PRESENCE.offline; readonly last_seen_at: string }
  | { readonly state: typeof RELAY_PRESENCE.unseen }

export interface RelayDevice {
  readonly dev: string
  readonly name: string
  readonly added_at: string
  readonly presence: RelayDevicePresence
}

export type RelayPairRequestState =
  | { readonly kind: typeof RELAY_PAIR_REQUEST.none }
  | {
      readonly kind: typeof RELAY_PAIR_REQUEST.waiting
      readonly dev: string
      readonly name: string
      readonly code: string
    }

export interface RelayStatus {
  readonly connection: RelayConnection
  readonly enabled: boolean
  readonly relay_url: string
  readonly keep_awake: boolean
  readonly keeping_awake: number
  readonly pair_request: RelayPairRequestState
  readonly devices: readonly RelayDevice[]
}

export interface RelayPairOffer {
  readonly link: string
  readonly expires_at: string
}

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
