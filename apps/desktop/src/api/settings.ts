import { toConfigSettings, type ConfigSettings } from "@arden-hq/protocol/config";
import {
  modelDecoders,
  modelRequests,
  modelRoutes,
  type ModelCatalog,
  type ModelResetScope,
  type ModelSettingsPatch,
  type ModelSettingsWire
} from "@arden-hq/protocol/models";
import { toolDecoders, toolRoutes, type ToolCatalogResponse } from "@arden-hq/protocol/tools";
import { apiDecoded, apiJson } from "@/api/core";

export function getServerConfig(): Promise<ConfigSettings> {
  return apiJson<ModelSettingsWire>(modelRoutes.settings).then(toConfigSettings);
}

export function getServerModels(): Promise<ModelCatalog> {
  return apiDecoded(modelRoutes.catalog, modelDecoders.catalog);
}

export function resetModelSettings(scope: ModelResetScope): Promise<ConfigSettings> {
  return apiJson<ModelSettingsWire>(modelRoutes.resetSettings, {
    method: "POST",
    body: modelRequests.reset({ scope })
  }).then(toConfigSettings);
}

export function patchModelSettings(patch: ModelSettingsPatch): Promise<ConfigSettings> {
  return apiJson<ModelSettingsWire>(modelRoutes.settings, {
    method: "PATCH",
    body: modelRequests.update(patch)
  }).then(toConfigSettings);
}

export function listToolsApi(): Promise<ToolCatalogResponse> {
  return apiDecoded(toolRoutes.catalog, toolDecoders.catalog);
}

export async function transcribeAudio(clip: {
  mediaType: "audio/webm";
  base64: string;
  signal: AbortSignal;
}): Promise<string> {
  const result = await apiJson<{ readonly text: string }>(modelRoutes.transcribe, {
    method: "POST",
    body: JSON.stringify({ media_type: clip.mediaType, data: clip.base64 }),
    timeout: 120_000,
    signal: clip.signal
  });
  return result.text;
}
