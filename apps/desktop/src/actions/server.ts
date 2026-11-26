import type { ConfigSettings } from "@arden-hq/protocol/config";
import type {
  ModelAssignment,
  ModelResetScope,
  ModelRole,
  ModelSettingsPatch,
  ModelSettingsResponse
} from "@arden-hq/protocol/models";
import { patchModelSettings, resetModelSettings } from "@/api/settings";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import { MODEL_RESET_SCOPE } from "@/lib/protocolValues/models";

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

function mergeModelSettingsPatch(
  settings: ModelSettingsResponse,
  patch: ModelSettingsPatch
): ModelSettingsResponse {
  const { chatModelId, modelReasoning, roles } = patch;
  let chat = chatModelId === undefined ? settings.chat : { ...settings.chat, modelId: chatModelId };
  let reasoningByModel = settings.reasoningByModel;
  if (modelReasoning !== undefined) {
    const { [modelReasoning.modelId]: _previous, ...others } = settings.reasoningByModel;
    reasoningByModel =
      modelReasoning.effort === null
        ? others
        : { ...others, [modelReasoning.modelId]: modelReasoning.effort };
    if (modelReasoning.modelId === settings.chat.modelId) {
      chat = { ...chat, reasoningEffort: modelReasoning.effort };
    }
  }
  const mergeRole = (role: ModelRole): ModelAssignment => {
    const existing = settings.roles[role];
    const setup = roles?.[role];
    if (setup === undefined) return existing;
    return {
      modelId:
        setup.modelId === undefined ? existing.modelId : (setup.modelId ?? settings.chat.modelId),
      reasoningEffort:
        setup.reasoningEffort === undefined ? existing.reasoningEffort : setup.reasoningEffort
    };
  };
  const nextRoles: ModelSettingsResponse["roles"] =
    roles === undefined
      ? settings.roles
      : {
          background: mergeRole("background"),
          helper: mergeRole("helper")
        };
  return {
    ...settings,
    chat,
    reasoningByModel,
    roles: nextRoles,
    atDefaults: {
      chat: settings.atDefaults.chat && chatModelId === undefined && modelReasoning === undefined,
      roles: settings.atDefaults.roles && roles === undefined
    }
  };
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
  if (scope === MODEL_RESET_SCOPE.roles) return { roles: current.roles };
  const chatModel = current.chat.modelId;
  if (chatModel === null) return {};
  return {
    chatModelId: chatModel,
    modelReasoning: { modelId: chatModel, effort: current.chat.reasoningEffort }
  };
}

export async function restoreModelScope(
  scope: ModelResetScope,
  current: ModelSettingsResponse
): Promise<() => Promise<void>> {
  const previous = previousModelScope(scope, current);
  await resetServerModelSettings(scope);
  return () => updateModelSettingsOptimistic(previous);
}
