import { decoderFor, projectedDecoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  ModelCatalogResponseSchema,
  ModelResetRequestSchema,
  ModelSettingsResponseSchema,
  ModelSettingsPatchRequestSchema,
  TranscribeResponseSchema,
  changeToWire,
  mapCatalog,
  type ModelSettingsPatch
} from "./schema.js"

export * from "./schema.js"

export const modelDecoders = {
  catalog: projectedDecoderFor(ModelCatalogResponseSchema, mapCatalog, "Invalid model catalog"),
  settings: decoderFor(ModelSettingsResponseSchema, "Invalid model settings"),
  transcription: decoderFor(TranscribeResponseSchema, "Invalid transcription")
} as const

export const modelRequests = {
  reset: strictEncoderFor(ModelResetRequestSchema, "Invalid model reset"),
  update: strictEncoderFor(
    ModelSettingsPatchRequestSchema,
    "Invalid model settings patch",
    (value: ModelSettingsPatch) => ({ changes: value.map(changeToWire) })
  )
} as const

export const modelRoutes = {
  catalog: "/models",
  settings: "/config",
  resetSettings: "/config/models/reset",
  transcribe: "/transcribe"
}
