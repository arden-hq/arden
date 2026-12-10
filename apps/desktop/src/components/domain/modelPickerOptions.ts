import type { ConfigSettings } from "@arden-hq/protocol/config";
import type {
  ModelCatalog,
  ModelOption,
  ModelProvider,
  ServiceTier
} from "@arden-hq/protocol/models";
import { prettyModelName } from "@/lib/models/modelNames";

function catalogModel(
  catalog: ModelCatalog | null | undefined,
  model: string
): ModelOption | undefined {
  for (const provider of catalog?.providers ?? []) {
    const option = provider.models.find((candidate) => candidate.id === model);
    if (option) return option;
  }
  return undefined;
}

export function catalogReasoningEfforts(
  catalog: ModelCatalog | null | undefined,
  model: string
): ReadonlyArray<string> {
  return catalogModel(catalog, model)?.reasoningEfforts ?? [];
}

export function catalogServiceTiers(
  catalog: ModelCatalog | null | undefined,
  model: string
): ReadonlyArray<ServiceTier> {
  return catalogModel(catalog, model)?.serviceTiers ?? [];
}

export function pickModelName(model: string, catalog: ModelCatalog | null | undefined): string {
  return catalogModel(catalog, model)?.name.trim() || prettyModelName(model);
}

function configuredModelChoices(config: ConfigSettings | null): string[] {
  if (!config) return [];
  return [
    config.models.chat.modelId,
    ...Object.values(config.models.roles).map((role) => role.modelId)
  ].filter((model): model is string => Boolean(model));
}

function availableModelChoices(
  currentModel: string | null,
  catalogModels?: string[] | null
): string[] {
  return [
    ...new Set(
      [currentModel, ...(catalogModels ?? [])].filter((model): model is string => Boolean(model))
    )
  ];
}

export function pickerProviders(
  catalog: ModelCatalog | null,
  config: ConfigSettings | null,
  currentModel: string | null
): ReadonlyArray<ModelProvider> {
  if (catalog?.providers.length) return catalog.providers;
  const configured = availableModelChoices(currentModel, configuredModelChoices(config));
  return [
    {
      id: "configured",
      name: "Configured",
      models: configured.map((id) => ({ id, name: id, reasoningEfforts: [], serviceTiers: [] }))
    }
  ];
}
