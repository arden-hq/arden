import {
  MODEL_RESET_SCOPE,
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  REASONING_TARGET,
  type ModelAssignment,
  type ModelCatalog,
  type ModelResetScope,
  type ModelRole,
  type ModelSettingsPatch
} from "@arden-hq/protocol/models"
import { Result, Schema } from "effect"
import type { ModelDefinition, ModelHost } from "../../models/host.js"
import type { ModelSettingsSnapshot } from "./store.js"

const S = Schema
const ROLES = ["background", "helper", "aside"] as const
const Text = S.Trim.check(S.isMinLength(1), S.isMaxLength(512))
const Effort = S.Trim.check(S.isMinLength(1), S.isMaxLength(128))
const Assignment = S.Struct({ modelId: S.NullOr(Text), reasoningEffort: S.NullOr(Effort) })

export const SettingsJson = S.fromJsonString(
  S.Struct({
    chatModelId: S.NullOr(Text),
    modelReasoningEfforts: S.Record(Text, Effort),
    roleOverrides: S.Struct({ background: Assignment, helper: Assignment, aside: Assignment })
  })
)
export type PersistedModelSettings = (typeof SettingsJson)["Type"]

export interface SettingsFault {
  readonly reason: "invalid" | "conflict" | "unavailable"
  readonly message: string
}

export interface ModelSettingsRuntime {
  readonly available: boolean
  readonly catalog: ModelCatalog
  readonly defaults: PersistedModelSettings
  readonly models: ReadonlyMap<string, ModelDefinition>
}

const assign = (
  modelId: string | null = null,
  reasoningEffort: string | null = null
): ModelAssignment => ({
  modelId,
  reasoningEffort
})
const roles = (make: (role: ModelRole) => ModelAssignment = () => assign()) => ({
  background: make("background"),
  helper: make("helper"),
  aside: make("aside")
})
const emptySettings = (): PersistedModelSettings => ({
  chatModelId: null,
  modelReasoningEfforts: {},
  roleOverrides: roles()
})

export const emptySnapshot = (): ModelSettingsSnapshot => ({
  effective: { chat: assign(), roles: roles() },
  atDefaults: { chat: true, roles: true },
  ...emptySettings()
})

const DEFAULT_REASONING_EFFORT = "medium"

const effortFor = (
  s: PersistedModelSettings,
  defaults: PersistedModelSettings,
  id: string | null
): string | null =>
  id === null ? null : (s.modelReasoningEfforts[id] ?? defaults.modelReasoningEfforts[id] ?? null)

const defaultEffortFor = (
  model: ModelDefinition,
  declared: string | undefined
): string | undefined => {
  if (declared !== undefined) return declared
  if (model.reasoningEfforts.includes(DEFAULT_REASONING_EFFORT)) return DEFAULT_REASONING_EFFORT
  return undefined
}

const fail = <A>(
  reason: SettingsFault["reason"],
  message: string
): Result.Result<A, SettingsFault> => Result.fail({ reason, message })

export const resetScope = (
  stored: PersistedModelSettings,
  defaults: PersistedModelSettings,
  scope: ModelResetScope
): PersistedModelSettings =>
  scope === MODEL_RESET_SCOPE.chat
    ? {
        ...stored,
        chatModelId: defaults.chatModelId,
        modelReasoningEfforts: { ...defaults.modelReasoningEfforts }
      }
    : { ...stored, roleOverrides: roles((r) => ({ ...defaults.roleOverrides[r] })) }

export const makeSettingsRuntime = (host?: ModelHost): ModelSettingsRuntime => {
  const models = new Map((host?.models ?? []).map((m) => [m.id, m]))
  const groups = new Map<string, { name: string; models: Array<ModelDefinition> }>()
  for (const m of models.values()) {
    const g = groups.get(m.provider.id)
    if (g === undefined) groups.set(m.provider.id, { name: m.provider.name, models: [m] })
    else g.models.push(m)
  }
  return {
    available: models.size > 0,
    models,
    catalog: {
      providers: [...groups].map(([id, g]) => ({
        id,
        name: g.name,
        models: g.models.map(({ id: mid, name, reasoningEfforts }) => ({
          id: mid,
          name,
          reasoningEfforts: [...reasoningEfforts]
        }))
      }))
    },
    defaults:
      host === undefined
        ? emptySettings()
        : {
            chatModelId: host.defaults.chatModelId,
            modelReasoningEfforts: Object.fromEntries(
              [...models.values()].flatMap((model) => {
                const effort = defaultEffortFor(model, host.defaults.reasoningEfforts[model.id])
                return effort === undefined ? [] : [[model.id, effort] as const]
              })
            ),
            roleOverrides: roles((r) => ({ ...(host.defaults.roles[r] ?? assign()) }))
          }
  }
}

export const validTarget = (
  runtime: ModelSettingsRuntime,
  modelId: string | null,
  effort?: string | null
): Result.Result<void, SettingsFault> => {
  if (modelId === null)
    return effort != null
      ? fail("invalid", "A reasoning effort requires a model")
      : Result.succeed(undefined)
  if (!runtime.available) return fail("unavailable", "No model catalog is configured")
  const selected = runtime.models.get(modelId)
  if (selected === undefined) return fail("invalid", `Model ${modelId} is not available`)
  if (effort != null && !selected.reasoningEfforts.includes(effort))
    return fail("invalid", `Reasoning effort ${effort} is not supported by ${modelId}`)
  return Result.succeed(undefined)
}

export const snapshot = (
  stored: PersistedModelSettings,
  defaults: PersistedModelSettings
): ModelSettingsSnapshot => {
  const effectiveEfforts = { ...defaults.modelReasoningEfforts, ...stored.modelReasoningEfforts }
  const chat = assign(stored.chatModelId, effortFor(stored, defaults, stored.chatModelId))
  const entries = Object.entries(effectiveEfforts)
  const sameChat =
    stored.chatModelId === defaults.chatModelId &&
    entries.length === Object.keys(defaults.modelReasoningEfforts).length &&
    entries.every(([id, eff]) => defaults.modelReasoningEfforts[id] === eff)
  return {
    effective: {
      chat,
      roles: roles((r) => {
        const ov = stored.roleOverrides[r]
        const mid = ov.modelId ?? chat.modelId
        return assign(mid, ov.reasoningEffort ?? effortFor(stored, defaults, mid))
      })
    },
    atDefaults: {
      chat: sameChat,
      roles: ROLES.every(
        (r) =>
          stored.roleOverrides[r].modelId === defaults.roleOverrides[r].modelId &&
          stored.roleOverrides[r].reasoningEffort === defaults.roleOverrides[r].reasoningEffort
      )
    },
    chatModelId: stored.chatModelId,
    modelReasoningEfforts: effectiveEfforts,
    roleOverrides: roles((r) => ({ ...stored.roleOverrides[r] }))
  }
}

export const applyPatch = (
  stored: PersistedModelSettings,
  patch: ModelSettingsPatch,
  runtime: ModelSettingsRuntime
): Result.Result<PersistedModelSettings, SettingsFault> => {
  if (!runtime.available) return fail("unavailable", "No model catalog is configured")
  let chatModelId = stored.chatModelId
  const efforts = { ...stored.modelReasoningEfforts }
  const overrides = roles((r) => ({ ...stored.roleOverrides[r] }))
  for (const ch of patch) {
    let check: Result.Result<void, SettingsFault> = Result.succeed(undefined)
    switch (ch.kind) {
      case MODEL_SETTINGS_CHANGE.chatModel: {
        const mid = ch.model.kind === MODEL_TARGET.model ? ch.model.modelId : null
        check = validTarget(runtime, mid)
        if (Result.isSuccess(check)) chatModelId = mid
        break
      }
      case MODEL_SETTINGS_CHANGE.modelReasoning: {
        const eff = ch.reasoning.kind === REASONING_TARGET.effort ? ch.reasoning.effort : null
        check = validTarget(runtime, ch.modelId, eff)
        if (Result.isSuccess(check)) {
          if (eff === null) delete efforts[ch.modelId]
          else efforts[ch.modelId] = eff
        }
        break
      }
      case MODEL_SETTINGS_CHANGE.roleModel:
      case MODEL_SETTINGS_CHANGE.roleReasoning: {
        const prev = overrides[ch.role]
        let mid = prev.modelId
        let eff: string | null = null
        if (ch.kind === MODEL_SETTINGS_CHANGE.roleModel) {
          mid = ch.model.kind === MODEL_TARGET.model ? ch.model.modelId : null
          eff = mid !== null && mid === prev.modelId ? prev.reasoningEffort : null
        } else {
          eff = ch.reasoning.kind === REASONING_TARGET.effort ? ch.reasoning.effort : null
        }
        if (mid !== null || eff !== null) check = validTarget(runtime, mid ?? chatModelId, eff)
        if (Result.isSuccess(check)) overrides[ch.role] = assign(mid, eff)
        break
      }
    }
    if (Result.isFailure(check)) return Result.fail(check.failure)
  }
  return Result.succeed({ chatModelId, modelReasoningEfforts: efforts, roleOverrides: overrides })
}

const resolveAssign = (
  selected: ModelAssignment,
  runtime: ModelSettingsRuntime
): Result.Result<ModelAssignment, SettingsFault> => {
  if (selected.modelId === null) return Result.succeed(selected)
  const def = runtime.models.get(selected.modelId)
  if (def === undefined) return fail("conflict", `Model ${selected.modelId} is not available`)
  const eff =
    selected.reasoningEffort !== null && def.reasoningEfforts.includes(selected.reasoningEffort)
      ? selected.reasoningEffort
      : null
  return Result.succeed(assign(selected.modelId, eff))
}

export const selectModel = (
  stored: PersistedModelSettings,
  override: string | null,
  runtime: ModelSettingsRuntime
): Result.Result<ModelAssignment, SettingsFault> => {
  const modelId = override ?? stored.chatModelId
  return resolveAssign(assign(modelId, effortFor(stored, runtime.defaults, modelId)), runtime)
}

export const selectRole = (
  stored: PersistedModelSettings,
  role: ModelRole,
  runtime: ModelSettingsRuntime
): Result.Result<ModelAssignment, SettingsFault> =>
  resolveAssign(snapshot(stored, runtime.defaults).effective.roles[role], runtime)
