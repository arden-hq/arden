import type { ConfigSettings } from "@arden-hq/protocol/config";
import {
  MODEL_ROLE,
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  REASONING_TARGET,
  SERVICE_TIER_TARGET,
  type ModelResetScope,
  type ModelSettingsChange,
  type ModelSettingsPatch,
  type ModelSettingsResponse
} from "@arden-hq/protocol/models";
import { patchModelSettings, resetModelSettings } from "@/api/settings";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";

interface ConfigPatch {
  readonly owner: "models";
  readonly patch: ModelSettingsPatch;
}

export async function fetchServerConfig(): Promise<void> {
  await Promise.all([serverConfigRemote.refresh(), serverModelsRemote.refresh()]);
}

export async function updateModelSettings(patch: ModelSettingsPatch): Promise<void> {
  serverConfigRemote.set(await patchModelSettings(patch));
}

function mergeConfigPatch(config: ConfigSettings, patch: ConfigPatch): ConfigSettings {
  return { ...config, models: mergeModelSettingsPatch(config.models, patch.patch) };
}

function mergeModelSettingsChange(
  settings: ModelSettingsResponse,
  change: ModelSettingsChange
): ModelSettingsResponse {
  switch (change.kind) {
    case MODEL_SETTINGS_CHANGE.chatModel:
      return {
        ...settings,
        chat: {
          ...settings.chat,
          modelId: change.model.kind === MODEL_TARGET.model ? change.model.modelId : null
        },
        atDefaults: { ...settings.atDefaults, chat: false }
      };
    case MODEL_SETTINGS_CHANGE.modelReasoning: {
      const { [change.modelId]: _previous, ...others } = settings.reasoningByModel;
      const effort =
        change.reasoning.kind === REASONING_TARGET.effort ? change.reasoning.effort : null;
      return {
        ...settings,
        reasoningByModel: effort === null ? others : { ...others, [change.modelId]: effort },
        chat:
          change.modelId === settings.chat.modelId
            ? { ...settings.chat, reasoningEffort: effort }
            : settings.chat,
        atDefaults: { ...settings.atDefaults, chat: false }
      };
    }
    case MODEL_SETTINGS_CHANGE.modelServiceTier: {
      const { [change.modelId]: _previous, ...others } = settings.serviceTierByModel;
      const tier =
        change.serviceTier.kind === SERVICE_TIER_TARGET.tier ? change.serviceTier.tier : null;
      return {
        ...settings,
        serviceTierByModel: tier === null ? others : { ...others, [change.modelId]: tier },
        chat:
          change.modelId === settings.chat.modelId
            ? { ...settings.chat, serviceTier: tier }
            : settings.chat,
        atDefaults: { ...settings.atDefaults, chat: false }
      };
    }
    case MODEL_SETTINGS_CHANGE.roleModel:
      return {
        ...settings,
        roles: {
          ...settings.roles,
          [change.role]: {
            ...settings.roles[change.role],
            modelId:
              change.model.kind === MODEL_TARGET.model
                ? change.model.modelId
                : settings.chat.modelId,
            serviceTier: null
          }
        },
        atDefaults: { ...settings.atDefaults, roles: false }
      };
    case MODEL_SETTINGS_CHANGE.roleReasoning:
      return {
        ...settings,
        roles: {
          ...settings.roles,
          [change.role]: {
            ...settings.roles[change.role],
            reasoningEffort:
              change.reasoning.kind === REASONING_TARGET.effort ? change.reasoning.effort : null
          }
        },
        atDefaults: { ...settings.atDefaults, roles: false }
      };
    case MODEL_SETTINGS_CHANGE.roleServiceTier:
      return {
        ...settings,
        roles: {
          ...settings.roles,
          [change.role]: {
            ...settings.roles[change.role],
            serviceTier:
              change.serviceTier.kind === SERVICE_TIER_TARGET.tier ? change.serviceTier.tier : null
          }
        },
        atDefaults: { ...settings.atDefaults, roles: false }
      };
  }
}

function mergeModelSettingsPatch(
  settings: ModelSettingsResponse,
  patch: ModelSettingsPatch
): ModelSettingsResponse {
  return patch.reduce(mergeModelSettingsChange, settings);
}

const pendingPatches: ConfigPatch[] = [];
let patchChain: Promise<unknown> = Promise.resolve();

function updateConfigOptimistic(patch: ConfigPatch): Promise<void> {
  const held = serverConfigRemote.get();
  if (held) serverConfigRemote.set(mergeConfigPatch(held, patch));
  pendingPatches.push(patch);
  const settle = () => pendingPatches.splice(pendingPatches.indexOf(patch), 1);
  const task = patchChain.then(async () => {
    let next: ConfigSettings;
    try {
      next = await patchModelSettings(patch.patch);
    } catch (error) {
      settle();
      await fetchServerConfig();
      const truth = serverConfigRemote.get();
      if (truth) serverConfigRemote.set(pendingPatches.reduce(mergeConfigPatch, truth));
      throw error;
    }
    settle();
    serverConfigRemote.set(pendingPatches.reduce(mergeConfigPatch, next));
  });
  patchChain = task.catch(() => undefined);
  return task;
}

export function updateModelSettingsOptimistic(patch: ModelSettingsPatch): Promise<void> {
  return updateConfigOptimistic({ owner: "models", patch });
}

function resetServerModelSettings(scope: ModelResetScope): Promise<void> {
  const task = patchChain.then(async () => {
    const next = await resetModelSettings(scope);
    serverConfigRemote.set(pendingPatches.reduce(mergeConfigPatch, next));
  });
  patchChain = task.catch(() => undefined);
  return task;
}

function previousModelScope(
  scope: ModelResetScope,
  current: ModelSettingsResponse
): ModelSettingsPatch {
  if (scope === "roles")
    return Object.values(MODEL_ROLE).flatMap((role): ModelSettingsPatch => {
      const assignment = current.roles[role];
      return [
        {
          kind: MODEL_SETTINGS_CHANGE.roleModel,
          role,
          model:
            assignment.modelId === null
              ? { kind: MODEL_TARGET.chat }
              : { kind: MODEL_TARGET.model, modelId: assignment.modelId }
        },
        {
          kind: MODEL_SETTINGS_CHANGE.roleReasoning,
          role,
          reasoning:
            assignment.reasoningEffort === null
              ? { kind: REASONING_TARGET.default }
              : { kind: REASONING_TARGET.effort, effort: assignment.reasoningEffort }
        },
        {
          kind: MODEL_SETTINGS_CHANGE.roleServiceTier,
          role,
          serviceTier:
            assignment.serviceTier === null
              ? { kind: SERVICE_TIER_TARGET.default }
              : { kind: SERVICE_TIER_TARGET.tier, tier: assignment.serviceTier }
        }
      ];
    });
  const chatModel = current.chat.modelId;
  if (chatModel === null) return [];
  return [
    {
      kind: MODEL_SETTINGS_CHANGE.chatModel,
      model: { kind: MODEL_TARGET.model, modelId: chatModel }
    },
    {
      kind: MODEL_SETTINGS_CHANGE.modelReasoning,
      modelId: chatModel,
      reasoning:
        current.chat.reasoningEffort === null
          ? { kind: REASONING_TARGET.default }
          : { kind: REASONING_TARGET.effort, effort: current.chat.reasoningEffort }
    },
    {
      kind: MODEL_SETTINGS_CHANGE.modelServiceTier,
      modelId: chatModel,
      serviceTier:
        current.chat.serviceTier === null
          ? { kind: SERVICE_TIER_TARGET.default }
          : { kind: SERVICE_TIER_TARGET.tier, tier: current.chat.serviceTier }
    }
  ];
}

export async function restoreModelScope(
  scope: ModelResetScope,
  current: ModelSettingsResponse
): Promise<() => Promise<void>> {
  const previous = previousModelScope(scope, current);
  await resetServerModelSettings(scope);
  return () => updateModelSettingsOptimistic(previous);
}
