import {
  MODEL_SETTINGS_CHANGE,
  REASONING_TARGET,
  SERVICE_TIER_TARGET,
  type ElevatedServiceTier,
  type ModelSettingsChange,
  type ReasoningTarget,
  type ServiceTierTarget
} from "@arden-hq/protocol/models";
import { useMemo } from "react";
import { fetchServerConfig, updateModelSettings } from "@/actions/server";
import { ModelPicker } from "@/components/domain/ModelPickers";
import {
  catalogReasoningEfforts,
  catalogServiceTiers,
  pickerProviders,
  pickModelName
} from "@/components/domain/modelPickerOptions";
import { Sparkles } from "@/components/icons";
import { SetupRowContent } from "@/components/layout/SetupRows";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { modelTail } from "@/lib/models/modelNames";
import { showNotice } from "@/lib/toast/toast";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";

function useAutomationModel(model: string | null, chatModel?: string | null) {
  const catalog = serverModelsRemote.useValue();
  const config = serverConfigRemote.useValue();
  const inherited =
    chatModel === undefined ? undefined : (chatModel ?? config?.models.chat.modelId);
  const effectiveModel = model ?? inherited ?? config?.models.roles.background?.modelId ?? "";
  let label = "Background model";
  if (model) label = modelTail(model);
  else if (chatModel !== undefined) label = pickModelName(effectiveModel, catalog);
  return { catalog, config, effectiveModel, label };
}

export function AutomationModelPicker({
  mutable,
  model,
  chatModel,
  changed = false,
  onChange
}: {
  mutable: boolean;
  model: string | null;
  chatModel?: string | null | undefined;
  changed?: boolean | undefined;
  onChange: (model: string | null) => void;
}): React.JSX.Element {
  const { catalog, config, effectiveModel, label } = useAutomationModel(model, chatModel);
  const { busy: pendingEffort, run } = useMutationState();
  const groups = useMemo(
    () => pickerProviders(catalog, config, effectiveModel),
    [catalog, config, effectiveModel]
  );

  const selectEffort = async (effort: string | null) => {
    if (!mutable || !effectiveModel || pendingEffort) return;
    const reasoning: ReasoningTarget =
      effort === null
        ? { kind: REASONING_TARGET.default }
        : { kind: REASONING_TARGET.effort, effort };
    const change: ModelSettingsChange =
      model === null && chatModel === undefined
        ? { kind: MODEL_SETTINGS_CHANGE.roleReasoning, role: "background", reasoning }
        : { kind: MODEL_SETTINGS_CHANGE.modelReasoning, modelId: effectiveModel, reasoning };
    await run(async () => {
      try {
        await updateModelSettings([change]);
      } catch (error) {
        showNotice(
          {
            title: "Couldn’t change the reasoning effort",
            detail: reportActionFailure("change Automation reasoning effort", error, {
              context: { model: effectiveModel, effort }
            }),
            status: { word: "failed", tone: "danger" }
          },
          "automation-effort-fail"
        );
        await fetchServerConfig();
      }
    });
  };

  const selectSpeed = async (tier: ElevatedServiceTier | null) => {
    if (!mutable || !effectiveModel || pendingEffort) return;
    const serviceTier: ServiceTierTarget =
      tier === null
        ? { kind: SERVICE_TIER_TARGET.default }
        : { kind: SERVICE_TIER_TARGET.tier, tier };
    const change: ModelSettingsChange =
      model === null && chatModel === undefined
        ? { kind: MODEL_SETTINGS_CHANGE.roleServiceTier, role: "background", serviceTier }
        : { kind: MODEL_SETTINGS_CHANGE.modelServiceTier, modelId: effectiveModel, serviceTier };
    await run(async () => {
      try {
        await updateModelSettings([change]);
      } catch (error) {
        showNotice(
          {
            title: "Couldn’t change the speed",
            detail: reportActionFailure("change Automation speed", error, {
              context: { model: effectiveModel, tier }
            }),
            status: { word: "failed", tone: "danger" }
          },
          "automation-speed-fail"
        );
        await fetchServerConfig();
      }
    });
  };

  return (
    <ModelPicker
      label={label}
      currentModel={effectiveModel}
      currentEffort={
        model === null && chatModel === undefined
          ? (config?.models.roles.background?.reasoningEffort ?? null)
          : (config?.models.reasoningByModel[effectiveModel] ?? null)
      }
      currentSpeed={
        model === null && chatModel === undefined
          ? (config?.models.roles.background?.serviceTier ?? null)
          : (config?.models.serviceTierByModel[effectiveModel] ?? null)
      }
      groups={groups}
      efforts={catalogReasoningEfforts(catalog, effectiveModel)}
      speeds={catalogServiceTiers(catalog, effectiveModel)}
      disabled={!mutable || pendingEffort}
      side="bottom"
      appearance="setup"
      renderTrigger={({ name, effort, speed }) => (
        <SetupRowContent
          icon={Sparkles}
          label="Model"
          changed={changed}
          set={model !== null}
          value={
            <>
              {name}
              {effort && <em> {effort}</em>}
              {speed && <em> {speed}</em>}
            </>
          }
        />
      )}
      onSelectModel={(selected) => onChange(selected || null)}
      onSelectEffort={(effort) => void selectEffort(effort)}
      onSelectSpeed={(tier) => void selectSpeed(tier)}
    />
  );
}
