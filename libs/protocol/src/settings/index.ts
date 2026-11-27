import { strictEncoderFor } from "../common/boundary.js"
import { IntelligenceSettingsPatchRequestSchema, type IntelligenceSettingsPatch } from "./schema.js"
import { LimitSettingsPatchRequestSchema, type LimitSettingsPatch } from "./limits.js"

export * from "./schema.js"
export * from "./limits.js"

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
