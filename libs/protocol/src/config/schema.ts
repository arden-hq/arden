import {
  mapSettings,
  ModelSettingsPatchRequestSchema,
  type ModelSettingsResponse,
  type ModelSettingsWire
} from "../models/schema.js"

export type ConfigSettings = {
  readonly models: ModelSettingsResponse
}

export const ConfigPatchRequestSchema = ModelSettingsPatchRequestSchema

export const toConfigSettings = (config: ModelSettingsWire): ConfigSettings => ({
  models: mapSettings(config)
})
