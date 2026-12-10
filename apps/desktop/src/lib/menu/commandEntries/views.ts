import { countOf } from "@arden-hq/std/count";
import {
  SERVICE_TIER,
  type ElevatedServiceTier,
  type ModelOption,
  type ModelProvider,
  type ServiceTier
} from "@arden-hq/protocol/models";
import {
  Bot,
  Layers,
  Monitor,
  Moon,
  SlidersHorizontal,
  Sun,
  Zap,
  type ArdenIcon
} from "@/components/icons";
import type { ThemeChoice } from "@/stores";
import {
  modelName,
  prettyModelName,
  providerName,
  reasoningEffortLabel,
  serviceTierLabel
} from "@/lib/models/modelNames";
import type { CommandView } from "@/lib/menu/commandEntries/types";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";

export function modelLabel(providers: ReadonlyArray<ModelProvider>, model: string): string {
  for (const provider of providers) {
    const option = provider.models.find((candidate) => candidate.id === model);
    if (option) return modelName(option);
  }
  return prettyModelName(model);
}

export function findModelOption(
  providers: ReadonlyArray<ModelProvider>,
  model: string
): ModelOption | undefined {
  for (const provider of providers) {
    const option = provider.models.find((candidate) => candidate.id === model);
    if (option) return option;
  }
  return undefined;
}

export function buildEffortView(options: {
  readonly model: string;
  readonly modelTitle: string;
  readonly efforts: ReadonlyArray<string>;
  readonly currentEffort: string | null;
  readonly isCurrentModel: boolean;
  readonly applyModel: (model: string) => Promise<void>;
  readonly applyEffort: (model: string, effort: string) => Promise<void>;
}): CommandView {
  return {
    placeholder: `Choose effort for ${options.modelTitle}…`,
    entries: options.efforts.map((effort) => {
      const label = reasoningEffortLabel(effort);
      return {
        id: `effort:${options.model}:${effort}`,
        section: "model" as const,
        label,
        hint: effort === options.currentEffort ? "current" : undefined,
        icon: SlidersHorizontal,
        run: async () => {
          const switchModel = !options.isCurrentModel;
          const changeEffort = effort !== options.currentEffort;
          if (!switchModel && !changeEffort) return;
          try {
            if (switchModel) await options.applyModel(options.model);
            if (changeEffort) await options.applyEffort(options.model, effort);
          } catch (error) {
            showNotice(
              {
                title: switchModel
                  ? "Couldn’t switch the model"
                  : "Couldn’t update reasoning effort",
                detail: reportActionFailure(
                  switchModel ? "switch chat model" : "update reasoning effort",
                  error,
                  { context: { model: options.model, effort } }
                ),
                status: { word: "failed", tone: "danger" }
              },
              switchModel ? "default-model-fail" : "reasoning-effort-fail"
            );
          }
        },
        search: `${effort.toLowerCase()} ${label.toLowerCase()} effort reasoning`
      };
    })
  };
}

export function buildSpeedView(options: {
  readonly model: string;
  readonly modelTitle: string;
  readonly speeds: ReadonlyArray<ServiceTier>;
  readonly currentSpeed: ElevatedServiceTier | null;
  readonly applySpeed: (model: string, tier: ElevatedServiceTier | null) => Promise<void>;
}): CommandView {
  const active: ServiceTier = options.currentSpeed ?? SERVICE_TIER.standard;
  return {
    placeholder: `Choose speed for ${options.modelTitle}…`,
    entries: options.speeds.map((tier) => {
      const label = serviceTierLabel(tier);
      return {
        id: `speed:${options.model}:${tier}`,
        section: "model" as const,
        label,
        hint: tier === active ? "current" : undefined,
        icon: Zap,
        run: async () => {
          if (tier === active) return;
          try {
            await options.applySpeed(options.model, tier === SERVICE_TIER.standard ? null : tier);
          } catch (error) {
            showNotice(
              {
                title: "Couldn’t update speed",
                detail: reportActionFailure("update model speed", error, {
                  context: { model: options.model, tier }
                }),
                status: { word: "failed", tone: "danger" }
              },
              "model-speed-fail"
            );
          }
        },
        search: `${tier.toLowerCase()} ${label.toLowerCase()} speed fast ultrafast standard priority latency`
      };
    })
  };
}

export function buildProviderView(
  providers: ReadonlyArray<ModelProvider>,
  currentModel: string | undefined,
  reasoningByModel: Readonly<Record<string, string>>,
  applyModel: (model: string) => Promise<void>,
  applyEffort: (model: string, effort: string) => Promise<void>
): CommandView {
  return {
    placeholder: "Filter providers…",
    entries: providers.map((provider) => ({
      id: `provider:${provider.id}`,
      section: "provider" as const,
      label: providerName(provider),
      hint: `${countOf(provider.models.length, "model")}`,
      icon: Layers,
      children: () =>
        buildModelView(
          providerName(provider),
          provider.models,
          currentModel,
          reasoningByModel,
          applyModel,
          applyEffort
        ),
      search: `${provider.id.toLowerCase()} ${providerName(provider).toLowerCase()} provider`
    }))
  };
}

function buildModelView(
  provider: string,
  models: ReadonlyArray<ModelOption>,
  currentModel: string | undefined,
  reasoningByModel: Readonly<Record<string, string>>,
  applyModel: (model: string) => Promise<void>,
  applyEffort: (model: string, effort: string) => Promise<void>
): CommandView {
  return {
    placeholder: `Filter ${provider} models…`,
    entries: models.map((option) => {
      const model = option.id;
      const title = modelName(option);
      const isCurrent = model === currentModel;
      const currentEffort = reasoningByModel[model] ?? null;
      const shared = {
        id: `model:${model}`,
        section: "model" as const,
        label: title,
        hint: isCurrent ? "current" : undefined,
        icon: Bot,
        search: `${model.toLowerCase()} ${title.toLowerCase()} model`
      };
      if (option.reasoningEfforts.length > 1) {
        return {
          ...shared,
          children: () =>
            buildEffortView({
              model,
              modelTitle: title,
              efforts: option.reasoningEfforts,
              currentEffort,
              isCurrentModel: isCurrent,
              applyModel,
              applyEffort
            })
        };
      }
      return {
        ...shared,
        run: async () => {
          if (isCurrent) return;
          try {
            await applyModel(model);
          } catch (error) {
            showNotice(
              {
                title: "Couldn’t switch the model",
                detail: reportActionFailure("switch chat model", error, {
                  context: { model }
                }),
                status: { word: "failed", tone: "danger" }
              },
              "default-model-fail"
            );
          }
        }
      };
    })
  };
}

export function buildThemeView(
  current: ThemeChoice,
  setPref: <K extends "theme">(key: K, value: ThemeChoice) => void
): CommandView {
  const options: { id: ThemeChoice; label: string; icon: ArdenIcon }[] = [
    { id: "system", label: "System", icon: Monitor },
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon }
  ];
  return {
    placeholder: "Choose theme…",
    entries: options.map((opt) => ({
      id: `theme:${opt.id}`,
      section: "appearance" as const,
      label: opt.label,
      hint: opt.id === current ? "current" : undefined,
      icon: opt.icon,
      run: () => setPref("theme", opt.id),
      search: `${opt.label.toLowerCase()} theme`
    }))
  };
}
