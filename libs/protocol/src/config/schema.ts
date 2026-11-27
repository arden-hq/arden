import { withExtras } from "../common/schema.js"
import {
  mapSettings,
  ModelSettingsPatchRequestSchema,
  modelSettingsConsistency,
  modelSettingsResponseFields,
  type ModelSettingsResponse
} from "../models/schema.js"

export type ConfigSettings = {
  readonly models: ModelSettingsResponse
}

export const ConfigPatchRequestSchema = ModelSettingsPatchRequestSchema

export const ConfigResponseSchema = withExtras(modelSettingsResponseFields).check(
  modelSettingsConsistency
)

export const toConfigSettings = (config: typeof ConfigResponseSchema.Type): ConfigSettings => ({
  models: mapSettings(config)
})
