import type { ChatModelEndpoint, ModelEndpoints } from "@arden-hq/protocol/model-endpoints";
import {
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  REASONING_TARGET,
  type ModelRole,
  type ReasoningTarget
} from "@arden-hq/protocol/models";
import { isRecord } from "@arden-hq/std/json";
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
import { catalogReasoningEfforts } from "@/components/domain/modelPickerOptions";
import { ModelPicker } from "@/components/domain/ModelPickers";
import { FieldRow } from "@/components/layout/FieldRow";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import {
  CheckLine,
  KeyField,
  ModelRow,
  ModelStatus,
  ServiceSwitch
} from "@/features/settings/components/models/SearchModelSection";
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
import { hostOf } from "@/features/settings/lib/endpointCheck";
import {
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
} from "@/features/settings/lib/modelServers";
import { codexHint, useCodexAccount } from "@/hooks/useCodexAccount";
import { useModelEndpoints } from "@/hooks/useModelReads";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { asideBridge } from "@/lib/desktop/bridge";
import { userErrorText } from "@/lib/format/userErrorText";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useStore } from "@/stores";
import { ASIDE_LANGUAGE, type AsideLanguage } from "@/stores/pref-types";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";

const ROLE_TITLES: Record<ModelRole, string> = {
  background: "Background work model",
  helper: "Helper model",
  aside: "Aside model"
};
const SETTINGS_MODEL_KINDS: ModelRole[] = ["background", "helper"];
const ASIDE_LANGUAGE_OPTIONS: ReadonlyArray<{
  readonly value: AsideLanguage;
  readonly label: string;
}> = [
  { value: ASIDE_LANGUAGE.auto, label: "Auto" },
  { value: ASIDE_LANGUAGE.en, label: "English" },
  { value: ASIDE_LANGUAGE.ru, label: "Russian" },
  { value: ASIDE_LANGUAGE.enRu, label: "EN + RU" }
];
const SERVER_STATUS: Record<ServerHealth, { readonly word: string; readonly tone?: "bad" }> = {
  works: { word: "In use" },
  unreachable: { word: "Unreachable", tone: "bad" },
  key_refused: { word: "Key refused", tone: "bad" }
};
const reasoningTarget = (effort: string | null): ReasoningTarget =>
  effort === null ? { kind: REASONING_TARGET.default } : { kind: REASONING_TARGET.effort, effort };

export function ModelsTab(): React.JSX.Element {
  return (
    <>
      <CodexAccountSection />
      <AsideSection />
      <ModelServersSection />
      <ModelDefaults />
    </>
  );
}

function AsideSection() {
  const { value: config } = serverConfigRemote.useEntry();
  const { value: models } = serverModelsRemote.useEntry();
  const { error: modelError, runAs, isBusy } = useMutationState();
  const asideLanguage = useStore((s) => s.prefs.asideLanguage);
  const setPref = useStore((s) => s.setPref);
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useAsyncWork(async () => {
    const raw = await asideBridge()?.status();
    if (isRecord(raw)) {
      setSaved(raw["has_api_key"] === true);
    }
  }, []);

  const save = async () => {
    const key = draft.trim();
    if (key === "" || busy) return;
    setBusy(true);
    const bridge = asideBridge();
    const ok = bridge !== undefined && (await bridge.setKey(key).catch(() => false));
    if (ok) {
      setSaved(true);
      setDraft("");
    }
    setBusy(false);
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    const bridge = asideBridge();
    const ok = bridge !== undefined && (await bridge.clearKey().catch(() => false));
    if (ok) setSaved(false);
    setBusy(false);
  };

  const asideRole = config?.models.roles.aside;
  const asideModel = asideRole?.modelId ?? null;
  const asideEffort =
    asideRole?.reasoningEffort ??
    (asideModel && config ? (config.models.reasoningByModel[asideModel] ?? null) : null);
  const showModelPicker = Boolean(config && models && (asideModel || models.providers.length > 0));

  return (
    <Section label="Aside">
      <SettingsRows>
        {showModelPicker && models && (
          <SettingsSettingRow
            title={ROLE_TITLES.aside}
            detail="Defaults to your chat model."
            control={
              <ModelPicker
                currentModel={asideModel}
                currentEffort={asideEffort}
                efforts={asideModel ? catalogReasoningEfforts(models, asideModel) : []}
                groups={models.providers}
                side="bottom"
                appearance="field"
                disabled={isBusy("aside:model") || isBusy("aside:reasoning")}
                onSelectModel={(modelId) => {
                  if (modelId === asideModel) return;
                  const model = { kind: MODEL_TARGET.model, modelId } as const;
                  void runAs("aside:model", () =>
                    updateModelSettingsOptimistic([
                      { kind: MODEL_SETTINGS_CHANGE.roleModel, role: "aside", model }
                    ])
                  );
                }}
                onSelectEffort={(effort) => {
                  const reasoning = reasoningTarget(effort);
                  void runAs("aside:reasoning", () =>
                    updateModelSettingsOptimistic([
                      { kind: MODEL_SETTINGS_CHANGE.roleReasoning, role: "aside", reasoning }
                    ])
                  );
                }}
              />
            }
          />
        )}
        <SettingsSegmentRow
          title="Transcription language"
          detail="Hint for live speech recognition. Auto detects any language."
          value={asideLanguage}
          options={ASIDE_LANGUAGE_OPTIONS}
          onChange={(next) => setPref("asideLanguage", next)}
        />
        <SettingsSettingRow
          title="OpenAI API key"
          detail={saved ? "Saved in vault for live transcription." : "Used for live transcription."}
          control={
            <FieldRow
              fields={[
                <Input
                  key="aside-key"
                  type="password"
                  aria-label="OpenAI API key for Aside"
                  placeholder={saved ? "Saved in vault" : "sk-…"}
                  value={draft}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void save();
                  }}
                />
              ]}
              ends={
                saved
                  ? [
                      <Button
                        key="save"
                        size="sm"
                        disabled={busy || draft.trim() === ""}
                        onClick={() => void save()}
                      >
                        Replace
                      </Button>,
                      <Button
                        key="remove"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void remove()}
                      >
                        Remove
                      </Button>
                    ]
                  : [
                      <Button
                        key="save"
                        size="sm"
                        disabled={busy || draft.trim() === ""}
                        onClick={() => void save()}
                      >
                        Save key
                      </Button>
                    ]
              }
            />
          }
        />
      </SettingsRows>
      {modelError && <SettingsError title="Couldn’t update Aside model" message={modelError} />}
    </Section>
  );
}

function CodexAccountSection() {
  const { status, busy, changeConnection } = useCodexAccount();
  const state = status?.state;
  let actionLabel = busy ? "Waiting…" : "Sign in";
  if (state === "connected") actionLabel = "Sign out";
  else if (status?.canReset) actionLabel = "Clear saved login";

  return (
    <Section label="ChatGPT account">
      <SettingsRows>
        <SettingsSettingRow
          title="ChatGPT"
          detail={codexHint(status)}
          control={
            status === null ? (
              <SettingsSkeleton width={80} />
            ) : (
              <Button
                variant={state === "connected" || status.canReset ? "secondary" : "primary"}
                onClick={() => void changeConnection()}
                disabled={busy || (state === "unavailable" && !status.canReset)}
              >
                {actionLabel}
              </Button>
            )
          }
        />
      </SettingsRows>
    </Section>
  );
}

type DialogTarget = { kind: "add" } | { kind: "edit"; server: ChatModelEndpoint };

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

function ModelServersSection() {
  const endpoints = useModelEndpoints();
  const [dialog, setDialog] = useState<{ target: DialogTarget; open: boolean; key: number }>();
  const servers = endpoints.state.kind === LOAD_PHASE.ready ? endpoints.state.value.chat : [];
  const open = (target: DialogTarget) =>
    setDialog({ target, open: true, key: (dialog?.key ?? 0) + 1 });
  const closeIfStillShown = (key: number) =>
    setDialog((shown) => (shown?.key === key ? { ...shown, open: false } : shown));

  if (endpoints.state.kind === LOAD_PHASE.failed) {
    return (
      <Section label="Model servers">
        <SettingsError
          title="Couldn’t load your model servers"
          message={endpoints.state.message}
          onRetry={endpoints.retry}
        />
      </Section>
    );
  }

  return (
    <Section label="Model servers">
      <SettingsRows>
        {servers.map((server) => {
          const health = serverHealth(server);
          return (
            <ModelRow
              key={server.id}
              title={server.group}
              sub={serverRowDetail(server, health)}
              status={<ModelStatus {...SERVER_STATUS[health]} />}
              end={
                <Button
                  size="sm"
                  variant={health === "key_refused" ? undefined : "ghost"}
                  onClick={() => open({ kind: "edit", server })}
                >
                  {health === "key_refused" ? "Fix" : "Edit"}
                </Button>
              }
            />
          );
        })}
        <ModelRow
          title="Add a server"
          sub="llama.cpp, OpenRouter, or another chat model server."
          end={
            endpoints.state.kind === LOAD_PHASE.loading ? (
              <SettingsSkeleton width={48} />
            ) : (
              <Button size="sm" onClick={() => open({ kind: "add" })}>
                Add
              </Button>
            )
          }
        />
      </SettingsRows>
      {dialog !== undefined && (
        <ModelServerDialog
          key={dialog.key}
          open={dialog.open}
          saved={dialog.target.kind === DIALOG_MODE.edit ? dialog.target.server : undefined}
          onClose={() => closeIfStillShown(dialog.key)}
          onSaved={() => closeIfStillShown(dialog.key)}
          onChanged={() => void endpoints.apply(getModelEndpointsApi).catch(endpoints.retry)}
          onRemoved={(next) => void endpoints.apply(() => Promise.resolve(next))}
        />
      )}
    </Section>
  );
}

function ModelServerDialog({
  open,
  saved,
  onClose,
  onSaved,
  onChanged,
  onRemoved
}: {
  open: boolean;
  saved: ChatModelEndpoint | undefined;
  onClose: () => void;
  onSaved: () => void;
  onChanged: () => void;
  onRemoved: (endpoints: ModelEndpoints) => void;
}) {
  const formId = useId();
  const [form, setForm] = useState<ServerForm>(() => openServerForm(saved));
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

  return (
    <Dialog
      open={open}
      onClose={cancel}
      size="md"
      header={{ title: saved?.group ?? "Add a server" }}
      footerStart={
        saved !== undefined && (
          <ConfirmAction
            label={`Remove ${saved.group}`}
            description="Its models leave Arden’s model list. You can add it again later."
            confirmLabel="Remove server"
            busy={checking}
            triggerSize="md"
            onConfirm={() => remove(saved)}
          >
            Remove server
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
        <ServiceSwitch
          services={SERVER_SERVICES}
          labels={SERVER_SERVICE_LABEL}
          value={form.service}
          onChange={(service) => {
            if (checking) return;
            latestAsk.current += 1;
            setServiceSwitched(true);
            setForm(withServerService(service, saved));
          }}
        />
        {form.service !== "openrouter" && (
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
              autoFocus={!serviceSwitched && form.service === "openrouter"}
              value={form.key}
              keeps={serverKeepsKey(form, saved)}
              optional={form.service === "custom"}
              onChange={(key) => edit({ key })}
            />
            <Input
              label="Models"
              size="sm"
              placeholder="Model names, separated by commas"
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

export function ModelDefaults({
  only = "chat"
}: {
  only?: "chat" | "background-helper";
}): React.JSX.Element | null {
  const { value: config, error: configError } = serverConfigRemote.useEntry();
  const { value: models, error: modelsError } = serverModelsRemote.useEntry();
  const loadError = configError ?? modelsError;
  const { error, saved, runAs, isBusy, busy: saving } = useMutationState();

  if ((!config || !models) && !loadError) {
    return (
      <Section label="Default models">
        <SettingsRows>
          {["Model for new chats", ROLE_TITLES.background, ROLE_TITLES.helper].map((title) => (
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
      <Section label="Default models">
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
      <Section label="Default models">
        <SettingsEmpty title="No models yet" detail="Sign in to ChatGPT or add a server above." />
      </Section>
    );
  }
  if (only !== "chat" && !SETTINGS_MODEL_KINDS.some((k) => cfg.roles[k].modelId)) return null;

  type Slot = {
    key: string;
    title: string;
    current: string | null;
    effort: string | null;
    role?: ModelRole;
  };
  const slots: Slot[] =
    only === "chat"
      ? [
          {
            key: "chat_model",
            title: "Model for new chats",
            current: chatModel,
            effort: chatModel ? (cfg.reasoningByModel[chatModel] ?? null) : null
          }
        ]
      : SETTINGS_MODEL_KINDS.flatMap((role) => {
          const setup = cfg.roles[role];
          return setup.modelId
            ? [
                {
                  key: role,
                  title: ROLE_TITLES[role],
                  current: setup.modelId,
                  effort: setup.reasoningEffort ?? cfg.reasoningByModel[setup.modelId] ?? null,
                  role
                }
              ]
            : [];
        });

  return (
    <>
      {only === "chat" && (
        <SettingsPageAction>
          <RestoreDefaultsButton
            disabled={cfg.atDefaults.chat}
            status={{ busy: saving, saved }}
            noticeTitle="Model defaults restored"
            restore={() => restoreModelScope("chat", cfg)}
          />
        </SettingsPageAction>
      )}
      <Section label={only === "chat" ? "Default models" : "Models"}>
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
                  groups={models.providers}
                  side="bottom"
                  appearance="field"
                  disabled={
                    isBusy(`${slot.key}:model`) ||
                    isBusy(`${slot.key}:reasoning`) ||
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
