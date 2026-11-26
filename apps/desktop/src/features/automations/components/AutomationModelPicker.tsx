import { useMemo } from "react";
import {
  MODEL_SETTINGS_CHANGE,
  REASONING_TARGET,
  type ModelSettingsChange,
  type ReasoningTarget
} from "@arden-hq/protocol/models";
import { useMutationState } from "@/hooks/useMutationState";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import { fetchServerConfig, updateModelSettings } from "@/actions/server";
import { Sparkles } from "@/components/icons";
import { ModelPicker } from "@/components/domain/ModelPickers";
import { catalogReasoningEfforts, pickerProviders } from "@/components/domain/modelPickerOptions";
import { useAutomationModel } from "@/features/automations/hooks/useRunSetupReads";
import { SetupRowContent } from "@/components/layout/SetupRows";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";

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
  const catalog = serverModelsRemote.useValue();
  const config = serverConfigRemote.useValue();
  const { busy: pendingEffort, run } = useMutationState();

  const background = config?.models.roles.background;
  const { effectiveModel, label } = useAutomationModel({ model, chatModel });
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

  return (
    <ModelPicker
      label={label}
      currentModel={effectiveModel}
      currentEffort={
        model === null && chatModel === undefined
          ? (background?.reasoningEffort ?? null)
          : (config?.models.reasoningByModel[effectiveModel] ?? null)
      }
      groups={groups}
      efforts={catalogReasoningEfforts(catalog, effectiveModel)}
      disabled={!mutable || pendingEffort}
      side="bottom"
      appearance="setup"
      renderTrigger={({ name, effort }) => (
        <SetupRowContent
          icon={Sparkles}
          label="Model"
          changed={changed}
          set={model !== null}
          value={
            <>
              {name}
              {effort && <em> {effort}</em>}
            </>
          }
        />
      )}
      onSelectModel={(selected) => onChange(selected || null)}
      onSelectEffort={(effort) => void selectEffort(effort)}
    />
  );
}
