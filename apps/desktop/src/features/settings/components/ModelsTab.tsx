import {
  PROVIDER_CAPABILITY,
  type ChatEndpointService,
  type ChatModelEndpoint,
  type ModelEndpoints
} from "@arden-hq/protocol/model-endpoints";
import {
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  REASONING_TARGET,
  SERVICE_TIER_TARGET,
  type ElevatedServiceTier,
  type ModelRole,
  type ReasoningTarget,
  type ServiceTierTarget
} from "@arden-hq/protocol/models";
import { useId, useRef, useState, type ReactNode } from "react";
import {
  fetchServerConfig,
  restoreModelScope,
  updateModelSettingsOptimistic
} from "@/actions/server";
import {
  addModelServerApi,
  getModelEndpointsApi,
  removeModelServerApi,
  replaceModelServerApi
} from "@/api/modelEndpoints";
import {
  catalogReasoningEfforts,
  catalogServiceTiers
} from "@/components/domain/modelPickerOptions";
import { ModelPicker } from "@/components/domain/ModelPickers";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import {
  CheckLine,
  KeyField,
  ModelRow,
  ModelStatus
} from "@/features/settings/components/models/ModelControls";
import {
  RestoreDefaultsButton,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSegmentRow,
  SettingsSettingRow,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { DIALOG_MODE } from "@/features/settings/lib/dialogMode";
import { hostOf } from "@/lib/models/endpointCheck";
import {
  isAutoDiscoverApi,
  isHostedService,
  openServerForm,
  readServerForm,
  SERVER_SERVICE_LABEL,
  SERVER_SERVICES,
  serverDetail,
  serverFormWords,
  serverHealth,
  serverKeepsKey,
  withServerService,
  type ServerForm,
  type ServerHealth
} from "@/lib/models/modelServers";
import { codexHint, useCodexAccount } from "@/hooks/useCodexAccount";
import { useModelEndpoints } from "@/hooks/useModelReads";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { userErrorText } from "@/lib/format/userErrorText";
import { useStore, type DictationEngine } from "@/stores";
import { ASIDE_LANGUAGE, type AsideLanguage } from "@/stores/pref-types";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";

const ROLE_TITLES: Record<ModelRole, string> = {
  aside: "Aside model",
  background: "Background work model",
  helper: "Helper model"
};
const SETTINGS_MODEL_ROLES: ReadonlyArray<ModelRole> = ["aside", "background", "helper"];
const ASIDE_LANGUAGE_OPTIONS: ReadonlyArray<{
  readonly value: AsideLanguage;
  readonly label: string;
}> = [
  { value: ASIDE_LANGUAGE.auto, label: "Auto" },
  { value: ASIDE_LANGUAGE.en, label: "English" }
];
const DICTATION_OPTIONS: ReadonlyArray<{
  readonly value: DictationEngine;
  readonly label: string;
}> = [
  { value: "chatgpt", label: "ChatGPT" },
  { value: "openai", label: "OpenAI" },
  { value: "mac", label: "On this Mac" }
];
const SERVER_STATUS: Partial<
  Record<ServerHealth, { readonly word: string; readonly tone?: "bad" }>
> = {
  unreachable: { word: "Unreachable", tone: "bad" },
  key_refused: { word: "Key refused", tone: "bad" }
};
const SERVICE_OPTIONS = SERVER_SERVICES.map((service) => ({
  value: service,
  label: SERVER_SERVICE_LABEL[service]
}));
const reasoningTarget = (effort: string | null): ReasoningTarget =>
  effort === null ? { kind: REASONING_TARGET.default } : { kind: REASONING_TARGET.effort, effort };
const serviceTierTarget = (tier: ElevatedServiceTier | null): ServiceTierTarget =>
  tier === null ? { kind: SERVICE_TIER_TARGET.default } : { kind: SERVICE_TIER_TARGET.tier, tier };

type DialogTarget =
  | { kind: "add"; initialService?: ChatEndpointService | undefined }
  | { kind: "edit"; server: ChatModelEndpoint };

export function ModelsTab(): React.JSX.Element {
  const endpoints = useModelEndpoints();
  const [dialog, setDialog] = useState<{ target: DialogTarget; open: boolean; key: number }>();
  const servers = endpoints.state.kind === LOAD_PHASE.ready ? endpoints.state.value.chat : [];
  const liveAudioProvider = servers.find((server) =>
    server.capabilities.includes(PROVIDER_CAPABILITY.liveTranscription)
  );
  const openDialog = (target: DialogTarget) =>
    setDialog({ target, open: true, key: (dialog?.key ?? 0) + 1 });
  const closeIfStillShown = (key: number) =>
    setDialog((shown) => (shown?.key === key ? { ...shown, open: false } : shown));

  return (
    <>
      <ProvidersSection
        endpoints={endpoints}
        servers={servers}
        onAdd={(initialService) => openDialog({ kind: "add", initialService })}
        onEdit={(server) => openDialog({ kind: "edit", server })}
      />
      <ModelDefaults />
      <VoiceSection
        liveAudioProvider={liveAudioProvider}
        onConnectOpenAi={() => openDialog({ kind: "add", initialService: "openai" })}
      />
      {dialog !== undefined && (
        <ProviderDialog
          key={dialog.key}
          open={dialog.open}
          saved={dialog.target.kind === DIALOG_MODE.edit ? dialog.target.server : undefined}
          initialService={dialog.target.kind === "add" ? dialog.target.initialService : undefined}
          onClose={() => closeIfStillShown(dialog.key)}
          onSaved={() => closeIfStillShown(dialog.key)}
          onChanged={() => {
            void endpoints.apply(getModelEndpointsApi).catch(endpoints.retry);
            void fetchServerConfig();
          }}
          onRemoved={(next) => {
            void endpoints.apply(() => Promise.resolve(next));
            void fetchServerConfig();
          }}
        />
      )}
    </>
  );
}

function serverRowDetail(server: ChatModelEndpoint, health: ServerHealth): ReactNode {
  if (health === "works") return serverDetail(server);
  if (health === "unreachable")
    return "The server could not be reached. Its models fail until it answers.";
  return (
    <Text as="span" size="label" tone="bad">
      The service refused the key. Its models fail until you fix it.
    </Text>
  );
}

function ProvidersSection({
  endpoints,
  servers,
  onAdd,
  onEdit
}: {
  endpoints: ReturnType<typeof useModelEndpoints>;
  servers: ReadonlyArray<ChatModelEndpoint>;
  onAdd: (service?: ChatEndpointService) => void;
  onEdit: (server: ChatModelEndpoint) => void;
}) {
  const { status, busy, changeConnection } = useCodexAccount();
  const state = status?.state;
  let actionLabel = busy ? "Waiting…" : "Sign in";
  if (state === "connected") actionLabel = "Sign out";
  else if (status?.canReset) actionLabel = "Clear saved login";

  return (
    <Section label="Providers" anchor="models-providers">
      <SettingsRows>
        <SettingsSettingRow
          title="ChatGPT"
          detail={codexHint(status)}
          control={
            status === null ? (
              <SettingsSkeleton width={80} />
            ) : (
              <Button
                size="sm"
                variant={state === "connected" || status.canReset ? "secondary" : "primary"}
                onClick={() => void changeConnection()}
                disabled={busy || (state === "unavailable" && !status.canReset)}
              >
                {actionLabel}
              </Button>
            )
          }
        />
        {servers.map((server) => {
          const health = serverHealth(server);
          const status = SERVER_STATUS[health];
          return (
            <ModelRow
              key={server.id}
              title={server.group}
              sub={serverRowDetail(server, health)}
              status={status === undefined ? undefined : <ModelStatus {...status} />}
              end={
                <Button
                  size="sm"
                  variant={health === "key_refused" ? undefined : "ghost"}
                  onClick={() => onEdit(server)}
                >
                  {health === "key_refused" ? "Fix" : "Edit"}
                </Button>
              }
            />
          );
        })}
        <ModelRow
          title="Add a provider"
          sub="OpenAI, Anthropic, Gemini, OpenRouter, llama.cpp, or custom."
          end={
            endpoints.state.kind === LOAD_PHASE.loading ? (
              <SettingsSkeleton width={48} />
            ) : (
              <Button size="sm" onClick={() => onAdd()}>
                Add
              </Button>
            )
          }
        />
      </SettingsRows>
      {endpoints.state.kind === LOAD_PHASE.failed && (
        <SettingsError
          title="Couldn’t load your providers"
          message={endpoints.state.message}
          onRetry={endpoints.retry}
        />
      )}
    </Section>
  );
}

function VoiceSection({
  liveAudioProvider,
  onConnectOpenAi
}: {
  liveAudioProvider: ChatModelEndpoint | undefined;
  onConnectOpenAi: () => void;
}) {
  const dictationEngine = useStore((s) => s.prefs.dictationEngine);
  const asideLanguage = useStore((s) => s.prefs.asideLanguage);
  const setPref = useStore((s) => s.setPref);

  return (
    <Section label="Voice & Aside" anchor="models-voice">
      <SettingsRows>
        <SettingsSegmentRow
          title="Dictation"
          value={dictationEngine}
          options={DICTATION_OPTIONS}
          onChange={(next) => setPref("dictationEngine", next)}
        />
        <SettingsSegmentRow
          title="Aside language"
          value={asideLanguage}
          options={ASIDE_LANGUAGE_OPTIONS}
          onChange={(next) => setPref("asideLanguage", next)}
        />
        <ModelRow
          title="Aside live audio"
          sub={
            liveAudioProvider !== undefined
              ? `Using ${liveAudioProvider.group}.`
              : "Connect OpenAI above to enable live transcription."
          }
          end={
            liveAudioProvider === undefined ? (
              <Button size="sm" onClick={onConnectOpenAi}>
                Connect OpenAI
              </Button>
            ) : undefined
          }
        />
      </SettingsRows>
    </Section>
  );
}

function ProviderDialog({
  open,
  saved,
  initialService,
  onClose,
  onSaved,
  onChanged,
  onRemoved
}: {
  open: boolean;
  saved: ChatModelEndpoint | undefined;
  initialService: ChatEndpointService | undefined;
  onClose: () => void;
  onSaved: () => void;
  onChanged: () => void;
  onRemoved: (endpoints: ModelEndpoints) => void;
}) {
  const formId = useId();
  const [form, setForm] = useState<ServerForm>(() =>
    openServerForm(saved, initialService ?? "openai")
  );
  const [serviceSwitched, setServiceSwitched] = useState(false);
  const latestAsk = useRef(0);
  const read = readServerForm(form, saved);
  const checking = form.check.kind === "checking" || form.check.kind === "removing";

  const cancel = () => {
    latestAsk.current += 1;
    onClose();
  };
  const edit = (patch: Partial<Omit<ServerForm, "check">>) => {
    if (checking) return;
    latestAsk.current += 1;
    setForm({ ...form, ...patch, check: { kind: "idle" } });
  };

  const save = () => {
    if (read.kind !== "draft" || checking) return;
    const { draft } = read;
    const ask = ++latestAsk.current;
    const typed = form;
    setForm({ ...typed, check: { kind: "checking" } });
    const answer = (next: ServerForm["check"]) => {
      if (latestAsk.current === ask) setForm({ ...typed, check: next });
    };
    (saved === undefined ? addModelServerApi(draft) : replaceModelServerApi(saved.id, draft)).then(
      (result) => {
        if (result.result === "saved") {
          onChanged();
          if (latestAsk.current === ask) onSaved();
          return;
        }
        answer({ kind: "failed", failure: result, host: hostOf(draft.baseUrl) });
      },
      (cause: unknown) => answer({ kind: "error", message: userErrorText(cause) })
    );
  };

  const remove = (server: ChatModelEndpoint) => {
    const ask = ++latestAsk.current;
    setForm({ ...form, check: { kind: "removing" } });
    removeModelServerApi(server.id).then(
      (next) => {
        onRemoved(next);
        if (latestAsk.current === ask) onSaved();
      },
      (cause: unknown) => {
        if (latestAsk.current === ask)
          setForm({ ...form, check: { kind: "error", message: userErrorText(cause) } });
      }
    );
  };

  const hosted = isHostedService(form.service);
  const autoModels = isAutoDiscoverApi(form.service);

  return (
    <Dialog
      open={open}
      onClose={cancel}
      size="md"
      header={{ title: saved?.group ?? "Add a provider" }}
      footerStart={
        saved !== undefined && (
          <ConfirmAction
            label={`Remove ${saved.group}`}
            description="Its models leave Arden’s model list. You can add it again later."
            confirmLabel="Remove provider"
            busy={checking}
            triggerSize="md"
            onConfirm={() => remove(saved)}
          >
            Remove provider
          </ConfirmAction>
        )
      }
      footer={
        <>
          <Button variant="quiet" onClick={cancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={read.kind !== "draft" || checking}
          >
            Check and save
          </Button>
        </>
      }
    >
      <Stack
        as="form"
        id={formId}
        gap="md"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Select
          label="Provider"
          size="sm"
          value={form.service}
          options={SERVICE_OPTIONS}
          disabled={checking}
          onChange={(service) => {
            if (checking) return;
            latestAsk.current += 1;
            setServiceSwitched(true);
            setForm(withServerService(service, saved));
          }}
        />
        {!hosted && (
          <Input
            label="Address"
            size="sm"
            autoFocus={!serviceSwitched}
            placeholder="https://…/v1"
            spellCheck={false}
            value={form.address}
            onChange={(e) => edit({ address: e.currentTarget.value })}
          />
        )}
        {form.service !== "llama.cpp" && (
          <>
            <KeyField
              autoFocus={!serviceSwitched && hosted}
              value={form.key}
              keeps={serverKeepsKey(form, saved)}
              optional={form.service === "custom"}
              onChange={(key) => edit({ key })}
            />
            <Input
              label="Models"
              size="sm"
              placeholder={
                autoModels ? "Optional, separated by commas" : "Model names, separated by commas"
              }
              spellCheck={false}
              value={form.models}
              onChange={(e) => edit({ models: e.currentTarget.value })}
            />
          </>
        )}
        <CheckLine words={serverFormWords(form, saved)} />
      </Stack>
    </Dialog>
  );
}

function ModelDefaults(): React.JSX.Element {
  const { value: config, error: configError } = serverConfigRemote.useEntry();
  const { value: models, error: modelsError } = serverModelsRemote.useEntry();
  const loadError = configError ?? modelsError;
  const { error, saved, runAs, isBusy, busy: saving } = useMutationState();

  if ((!config || !models) && !loadError) {
    return (
      <Section label="Default models">
        <SettingsRows>
          {[
            "Model for new chats",
            ROLE_TITLES.aside,
            ROLE_TITLES.background,
            ROLE_TITLES.helper
          ].map((title) => (
            <SettingsSettingRow
              key={title}
              title={title}
              control={<SettingsSkeleton width={120} />}
            />
          ))}
        </SettingsRows>
      </Section>
    );
  }
  if (!config || !models) {
    return (
      <Section label="Default models" anchor="models-defaults">
        <SettingsError
          title="Couldn’t load your models"
          message={loadError ?? ""}
          onRetry={() => void fetchServerConfig()}
        />
      </Section>
    );
  }

  const cfg = config.models;
  const chatModel = cfg.chat.modelId;
  if (!chatModel && models.providers.length === 0) {
    return (
      <Section label="Default models" anchor="models-defaults">
        <SettingsEmpty title="No models yet" detail="Sign in to ChatGPT or add a provider above." />
      </Section>
    );
  }

  type Slot = {
    key: string;
    title: string;
    current: string | null;
    effort: string | null;
    speed: ElevatedServiceTier | null;
    role?: ModelRole;
  };
  const slots: Slot[] = [
    {
      key: "chat_model",
      title: "Model for new chats",
      current: chatModel,
      effort: chatModel ? (cfg.reasoningByModel[chatModel] ?? null) : null,
      speed: chatModel ? (cfg.serviceTierByModel[chatModel] ?? null) : null
    },
    ...SETTINGS_MODEL_ROLES.flatMap((role) => {
      const setup = cfg.roles[role];
      if (role !== "aside" && !setup.modelId) return [];
      return [
        {
          key: role,
          title: ROLE_TITLES[role],
          current: setup.modelId,
          effort:
            setup.reasoningEffort ??
            (setup.modelId ? (cfg.reasoningByModel[setup.modelId] ?? null) : null),
          speed: setup.serviceTier,
          role
        }
      ];
    })
  ];

  const atDefaults = cfg.atDefaults.chat && cfg.atDefaults.roles;

  return (
    <>
      <SettingsPageAction>
        <RestoreDefaultsButton
          disabled={atDefaults}
          status={{ busy: saving, saved }}
          noticeTitle="Model defaults restored"
          restore={async () => {
            const undos: Array<() => void | Promise<void>> = [];
            if (!cfg.atDefaults.chat) {
              const undo = await restoreModelScope("chat", cfg);
              if (undo !== null) undos.push(undo);
            }
            if (!cfg.atDefaults.roles) {
              const undo = await restoreModelScope("roles", cfg);
              if (undo !== null) undos.push(undo);
            }
            if (undos.length === 0) return null;
            return async () => {
              for (const undo of undos) await undo();
            };
          }}
        />
      </SettingsPageAction>
      <Section label="Default models" anchor="models-defaults">
        <SettingsRows>
          {slots.map((slot) => (
            <SettingsSettingRow
              key={slot.key}
              title={slot.title}
              control={
                <ModelPicker
                  currentModel={slot.current}
                  currentEffort={slot.effort}
                  efforts={slot.current ? catalogReasoningEfforts(models, slot.current) : []}
                  currentSpeed={slot.speed}
                  speeds={slot.current ? catalogServiceTiers(models, slot.current) : []}
                  groups={models.providers}
                  side="bottom"
                  appearance="field"
                  disabled={
                    isBusy(`${slot.key}:model`) ||
                    isBusy(`${slot.key}:reasoning`) ||
                    isBusy(`${slot.key}:speed`) ||
                    isBusy("reset")
                  }
                  onSelectModel={(modelId) => {
                    if (modelId === slot.current) return;
                    const model = { kind: MODEL_TARGET.model, modelId } as const;
                    void runAs(`${slot.key}:model`, () =>
                      updateModelSettingsOptimistic([
                        slot.role
                          ? { kind: MODEL_SETTINGS_CHANGE.roleModel, role: slot.role, model }
                          : { kind: MODEL_SETTINGS_CHANGE.chatModel, model }
                      ])
                    );
                  }}
                  onSelectEffort={(effort) => {
                    const reasoning = reasoningTarget(effort);
                    if (slot.role) {
                      const role = slot.role;
                      void runAs(`${slot.key}:reasoning`, () =>
                        updateModelSettingsOptimistic([
                          { kind: MODEL_SETTINGS_CHANGE.roleReasoning, role, reasoning }
                        ])
                      );
                    } else if (slot.current) {
                      const modelId = slot.current;
                      void runAs(`${slot.key}:reasoning`, () =>
                        updateModelSettingsOptimistic([
                          { kind: MODEL_SETTINGS_CHANGE.modelReasoning, modelId, reasoning }
                        ])
                      );
                    }
                  }}
                  onSelectSpeed={(tier) => {
                    const serviceTier = serviceTierTarget(tier);
                    if (slot.role) {
                      const role = slot.role;
                      void runAs(`${slot.key}:speed`, () =>
                        updateModelSettingsOptimistic([
                          { kind: MODEL_SETTINGS_CHANGE.roleServiceTier, role, serviceTier }
                        ])
                      );
                    } else if (slot.current) {
                      const modelId = slot.current;
                      void runAs(`${slot.key}:speed`, () =>
                        updateModelSettingsOptimistic([
                          { kind: MODEL_SETTINGS_CHANGE.modelServiceTier, modelId, serviceTier }
                        ])
                      );
                    }
                  }}
                />
              }
            />
          ))}
        </SettingsRows>
      </Section>
      {error && <SettingsError title="Couldn’t update model" message={error} />}
    </>
  );
}
