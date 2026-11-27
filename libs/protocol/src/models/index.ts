import { projectedDecoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  ModelCatalogResponseSchema,
  ModelResetRequestSchema,
  ModelSettingsPatchRequestSchema,
  changeToWire,
  mapCatalog,
  type ModelSettingsPatch
} from "./schema.js"

export * from "./schema.js"

export const modelDecoders = {
  catalog: projectedDecoderFor(ModelCatalogResponseSchema, mapCatalog, "Invalid model catalog")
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
