import { decoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  IntelligenceSettingsPatchRequestSchema,
  IntelligenceSettingsWireSchema,
  type IntelligenceSettingsPatch
} from "./schema.js"
import {
  LimitSettingsPatchRequestSchema,
  LimitSettingsWireSchema,
  type LimitSettingsPatch
} from "./limits.js"

export * from "./schema.js"
export * from "./limits.js"

export const intelligenceSettingsDecoders = {
  settings: decoderFor(IntelligenceSettingsWireSchema, "Invalid intelligence settings")
} as const

export const limitSettingsDecoders = {
  settings: decoderFor(LimitSettingsWireSchema, "Invalid limit settings")
} as const

export const intelligenceSettingsRequests = {
  update: strictEncoderFor(
    IntelligenceSettingsPatchRequestSchema,
    "Invalid intelligence settings patch",
    (changes: IntelligenceSettingsPatch) => ({ changes })
  )
} as const

export const intelligenceSettingsRoutes = Object.freeze({
  settings: "/settings/intelligence"
})

export const limitSettingsRequests = {
  update: strictEncoderFor(
    LimitSettingsPatchRequestSchema,
    "Invalid limit settings patch",
    (changes: LimitSettingsPatch) => ({ changes })
  )
} as const

export const limitSettingsRoutes = Object.freeze({
  settings: "/settings/limits"
})
