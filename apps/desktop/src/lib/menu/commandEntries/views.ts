import { countOf } from "@arden-hq/std/count";
import type { ModelOption, ModelProvider } from "@arden-hq/protocol/models";
import { Bot, Layers, Monitor, Moon, Sun, type ArdenIcon } from "@/components/icons";
import type { ThemeChoice } from "@/stores";
import { modelName, prettyModelName, providerName } from "@/lib/models/modelNames";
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

export function buildProviderView(
  providers: ReadonlyArray<ModelProvider>,
  currentModel: string | undefined,
  applyModel: (model: string) => Promise<void>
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
        buildModelView(providerName(provider), provider.models, currentModel, applyModel),
      search: `${provider.id.toLowerCase()} ${providerName(provider).toLowerCase()} provider`
    }))
  };
}

function buildModelView(
  provider: string,
  models: ReadonlyArray<ModelOption>,
  currentModel: string | undefined,
  applyModel: (model: string) => Promise<void>
): CommandView {
  return {
    placeholder: `Filter ${provider} models…`,
    entries: models.map((option) => {
      const model = option.id;
      return {
        id: `model:${model}`,
        section: "model" as const,
        label: modelName(option),
        hint: model === currentModel ? "current" : undefined,
        icon: Bot,
        run: async () => {
          if (model === currentModel) return;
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
        },
        search: `${model.toLowerCase()} ${modelName(option).toLowerCase()} model`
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
