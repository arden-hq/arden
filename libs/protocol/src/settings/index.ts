import { projectedDecoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  IntelligenceSettingsPatchRequestSchema,
  IntelligenceSettingsResponseSchema,
  mapSettings,
  type IntelligenceSettingsPatch
} from "./schema.js"
import {
  LimitSettingsPatchRequestSchema,
  LimitSettingsResponseSchema,
  mapLimitSettings,
  type LimitSettingsPatch
} from "./limits.js"

export * from "./schema.js"
export * from "./limits.js"

export const intelligenceSettingsDecoders = {
  settings: projectedDecoderFor(
    IntelligenceSettingsResponseSchema,
    mapSettings,
    "Invalid intelligence settings"
  )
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

export const limitSettingsDecoders = {
  settings: projectedDecoderFor(
    LimitSettingsResponseSchema,
    mapLimitSettings,
    "Invalid limit settings"
  )
} as const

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
