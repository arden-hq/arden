import { strictEncoderFor } from "../common/boundary.js"
import { RelayPairDecisionSchema, RelaySettingsPatchSchema, type RelayStatus } from "./schema.js"

export {
  RELAY_CONNECTION,
  RELAY_PAIR_REQUEST,
  RELAY_PRESENCE,
  RELAY_SETTING,
  type RelayPairOffer,
  type RelayStatus
} from "./schema.js"

export type RelayPairRequest = Extract<RelayStatus["pair_request"], { readonly kind: "waiting" }>
export type RelaySettingsPatch = typeof RelaySettingsPatchSchema.Type

export const relayRequests = {
  decision: strictEncoderFor(RelayPairDecisionSchema, "Invalid pairing decision"),
  settings: strictEncoderFor(RelaySettingsPatchSchema, "Invalid iPhone settings")
} as const

export const relayRoutes = {
  status: "/relay",
  pair: "/relay/pair",
  decision: "/relay/pair/decision",
  settings: "/relay/settings",
  device: (dev: string): string => `/relay/devices/${encodeURIComponent(dev)}`
} as const
