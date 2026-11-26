import { SettingsRows } from "@/components/layout/SettingsRows";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import {
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  REASONING_TARGET,
  type ModelProvider,
  type ModelRole,
  type ReasoningTarget
} from "@arden-hq/protocol/models";
import {
  fetchServerConfig,
  restoreModelScope,
  updateModelSettingsOptimistic
} from "@/actions/server";
import { ModelPicker } from "@/components/domain/ModelPickers";
import { catalogReasoningEfforts } from "@/components/domain/modelPickerOptions";
import { useMutationState } from "@/hooks/useMutationState";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { RestoreDefaultsButton } from "@/features/settings/components/RestoreDefaults";
import { Section } from "@/components/layout/Layout";
import {
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSettingRow,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { CodexAccountSection } from "@/features/settings/components/CodexAccountSection";
import { ModelServersSection } from "@/features/settings/components/models/ModelServersSection";

const NEW_CHATS = { title: "Model for new chats" };

const KIND_LABELS: Record<ModelRole, { title: string }> = {
  background: { title: "Background work model" },
  helper: { title: "Helper model" }
};

const reasoningTarget = (effort: string | null): ReasoningTarget =>
  effort === null ? { kind: REASONING_TARGET.default } : { kind: REASONING_TARGET.effort, effort };

const SETTINGS_MODEL_KINDS: ModelRole[] = ["background", "helper"];

export function ModelsTab(): React.JSX.Element {
  return (
    <>
      <CodexAccountSection />
      <ModelServersSection />
      <ModelDefaults />
    </>
  );
}

export function ModelDefaults({
  only = "chat"
}: {
  only?: ModelDefaultsOnly;
}): React.JSX.Element | null {
  const { value: config, error: configError } = serverConfigRemote.useEntry();
  const { value: models, error: modelsError } = serverModelsRemote.useEntry();
  const loadError = configError ?? modelsError;
  const { error, saved, runAs, isBusy, busy: saving } = useMutationState();

  if ((!config || !models) && !loadError) {
    return (
      <Section label="Default models">
        <SettingsRows>
          {[NEW_CHATS, KIND_LABELS.background, KIND_LABELS.helper].map((meta) => (
            <SettingsSettingRow
              key={meta.title}
              title={meta.title}
              control={<SettingsSkeleton width={120} />}
            />
          ))}
        </SettingsRows>
      </Section>
    );
  }

  if (!config || !models) {
    return (
      <Section label="Default models">
        <SettingsError
          title="Couldn’t load your models"
          message={settingsErrorMessage(loadError ?? "")}
          onRetry={() => void fetchServerConfig()}
        />
      </Section>
    );
  }

  const commit = (key: string, work: () => Promise<void>) => runAs(key, work);

  const cfg = config.models;
  const chatModel = cfg.chat.modelId;
  if (!chatModel && models.providers.length === 0) {
    return (
      <Section label="Default models">
        <SettingsEmpty title="No models yet" detail="Sign in to ChatGPT or add a server above." />
      </Section>
    );
  }

  if (
    only !== MODEL_DEFAULTS_ONLY.chat &&
    !SETTINGS_MODEL_KINDS.some((kind) => cfg.roles[kind].modelId)
  )
    return null;

  return (
    <>
      {only === MODEL_DEFAULTS_ONLY.chat && (
        <SettingsPageAction>
          <RestoreDefaultsButton
            disabled={cfg.atDefaults.chat}
            status={{ busy: saving, saved }}
            noticeTitle="Model defaults restored"
            restore={() => restoreModelScope("chat", cfg)}
          />
        </SettingsPageAction>
      )}
      <Section label={only === MODEL_DEFAULTS_ONLY.chat ? "Default models" : "Models"}>
        <SettingsRows>
          {only === MODEL_DEFAULTS_ONLY.chat && (
            <ModelSetting
              title={NEW_CHATS.title}
              current={chatModel}
              savingModel={isBusy("chat_model:model") || isBusy("reset")}
              savingReasoning={isBusy("chat_model:reasoning") || isBusy("reset")}
              groups={models.providers}
              efforts={chatModel ? catalogReasoningEfforts(models, chatModel) : []}
              currentReasoning={chatModel ? (cfg.reasoningByModel[chatModel] ?? null) : null}
              onSelect={(model) => {
                if (model === chatModel) return;
                void commit("chat_model:model", () =>
                  updateModelSettingsOptimistic([
                    {
                      kind: MODEL_SETTINGS_CHANGE.chatModel,
                      model: { kind: MODEL_TARGET.model, modelId: model }
                    }
                  ])
                );
              }}
              onSetReasoning={(effort) => {
                if (!chatModel) return;
                void commit("chat_model:reasoning", () =>
                  updateModelSettingsOptimistic([
                    {
                      kind: MODEL_SETTINGS_CHANGE.modelReasoning,
                      modelId: chatModel,
                      reasoning: reasoningTarget(effort)
                    }
                  ])
                );
              }}
            />
          )}

          {(only === MODEL_DEFAULTS_ONLY.chat ? [] : SETTINGS_MODEL_KINDS).map((kind) => {
            const setup = cfg.roles[kind];
            const current = setup.modelId;
            if (!current) return null;
            const meta = KIND_LABELS[kind];
            return (
              <ModelSetting
                key={kind}
                title={meta.title}
                current={current}
                savingModel={isBusy(`${kind}:model`) || isBusy("reset")}
                savingReasoning={isBusy(`${kind}:reasoning`) || isBusy("reset")}
                groups={models.providers}
                efforts={catalogReasoningEfforts(models, current)}
                currentReasoning={setup.reasoningEffort ?? cfg.reasoningByModel[current] ?? null}
                onSelect={(model) => {
                  if (model === current) return;
                  void commit(`${kind}:model`, () =>
                    updateModelSettingsOptimistic([
                      {
                        kind: MODEL_SETTINGS_CHANGE.roleModel,
                        role: kind,
                        model: { kind: MODEL_TARGET.model, modelId: model }
                      }
                    ])
                  );
                }}
                onSetReasoning={(effort) => {
                  void commit(`${kind}:reasoning`, () =>
                    updateModelSettingsOptimistic([
                      {
                        kind: MODEL_SETTINGS_CHANGE.roleReasoning,
                        role: kind,
                        reasoning: reasoningTarget(effort)
                      }
                    ])
                  );
                }}
              />
            );
          })}
        </SettingsRows>
      </Section>
      {error && <SettingsError title="Couldn’t update model" message={error} />}
    </>
  );
}

const MODEL_DEFAULTS_ONLY = { chat: "chat", backgroundHelper: "background-helper" } as const;
type ModelDefaultsOnly = (typeof MODEL_DEFAULTS_ONLY)[keyof typeof MODEL_DEFAULTS_ONLY];

function ModelSetting({
  title,
  current,
  groups,
  savingModel,
  savingReasoning,
  efforts,
  currentReasoning,
  onSelect,
  onSetReasoning
}: {
  title: string;
  current: string | null;
  groups: ReadonlyArray<ModelProvider>;
  savingModel: boolean;
  savingReasoning: boolean;
  efforts: ReadonlyArray<string>;
  currentReasoning: string | null;
  onSelect: (model: string) => void;
  onSetReasoning: (effort: string | null) => void;
}) {
  return (
    <SettingsSettingRow
      title={title}
      control={
        <ModelPicker
          currentModel={current}
          currentEffort={currentReasoning}
          efforts={efforts}
          groups={groups}
          side="bottom"
          appearance="field"
          disabled={savingModel || savingReasoning}
          onSelectModel={onSelect}
          onSelectEffort={onSetReasoning}
        />
      }
    />
  );
}
