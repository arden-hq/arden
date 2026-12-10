import {
  ELEVATED_SERVICE_TIER,
  MODEL_RESET_SCOPE,
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  REASONING_TARGET,
  SERVICE_TIER_TARGET,
  type ElevatedServiceTier,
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
const ElevatedTier = S.Literals(Object.values(ELEVATED_SERVICE_TIER))
const Assignment = S.Struct({
  modelId: S.NullOr(Text),
  reasoningEffort: S.NullOr(Effort),
  serviceTier: S.NullOr(ElevatedTier)
})

export const SettingsJson = S.fromJsonString(
  S.Struct({
    chatModelId: S.NullOr(Text),
    modelReasoningEfforts: S.Record(Text, Effort),
    modelServiceTiers: S.Record(Text, ElevatedTier),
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
  reasoningEffort: string | null = null,
  serviceTier: ElevatedServiceTier | null = null
): ModelAssignment => ({
  modelId,
  reasoningEffort,
  serviceTier
})
const roles = (make: (role: ModelRole) => ModelAssignment = () => assign()) => ({
  background: make("background"),
  helper: make("helper"),
  aside: make("aside")
})
const emptySettings = (): PersistedModelSettings => ({
  chatModelId: null,
  modelReasoningEfforts: {},
  modelServiceTiers: {},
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

const serviceTierFor = (
  s: PersistedModelSettings,
  defaults: PersistedModelSettings,
  id: string | null
): ElevatedServiceTier | null =>
  id === null ? null : (s.modelServiceTiers[id] ?? defaults.modelServiceTiers[id] ?? null)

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
        modelReasoningEfforts: { ...defaults.modelReasoningEfforts },
        modelServiceTiers: { ...defaults.modelServiceTiers }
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
        models: g.models.map(({ id: mid, name, reasoningEfforts, serviceTiers }) => ({
          id: mid,
          name,
          reasoningEfforts: [...reasoningEfforts],
          serviceTiers: [...(serviceTiers ?? [])]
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
            modelServiceTiers: { ...(host.defaults.serviceTiers ?? {}) },
            roleOverrides: roles((r) => {
              const role = host.defaults.roles[r]
              return role === undefined
                ? assign()
                : assign(role.modelId, role.reasoningEffort, role.serviceTier ?? null)
            })
          }
  }
}

export const validTarget = (
  runtime: ModelSettingsRuntime,
  modelId: string | null,
  effort?: string | null,
  serviceTier?: ElevatedServiceTier | null
): Result.Result<void, SettingsFault> => {
  if (modelId === null) {
    if (effort != null) return fail("invalid", "A reasoning effort requires a model")
    if (serviceTier != null) return fail("invalid", "A speed setting requires a model")
    return Result.succeed(undefined)
  }
  if (!runtime.available) return fail("unavailable", "No model catalog is configured")
  const selected = runtime.models.get(modelId)
  if (selected === undefined) return fail("invalid", `Model ${modelId} is not available`)
  if (effort != null && !selected.reasoningEfforts.includes(effort))
    return fail("invalid", `Reasoning effort ${effort} is not supported by ${modelId}`)
  if (serviceTier != null && !(selected.serviceTiers ?? []).includes(serviceTier))
    return fail("invalid", `Speed ${serviceTier} is not supported by ${modelId}`)
  return Result.succeed(undefined)
}

export const snapshot = (
  stored: PersistedModelSettings,
  defaults: PersistedModelSettings
): ModelSettingsSnapshot => {
  const effectiveEfforts = { ...defaults.modelReasoningEfforts, ...stored.modelReasoningEfforts }
  const effectiveTiers = { ...defaults.modelServiceTiers, ...stored.modelServiceTiers }
  const chat = assign(
    stored.chatModelId,
    effortFor(stored, defaults, stored.chatModelId),
    serviceTierFor(stored, defaults, stored.chatModelId)
  )
  const entries = Object.entries(effectiveEfforts)
  const tierEntries = Object.entries(effectiveTiers)
  const sameChat =
    stored.chatModelId === defaults.chatModelId &&
    entries.length === Object.keys(defaults.modelReasoningEfforts).length &&
    entries.every(([id, eff]) => defaults.modelReasoningEfforts[id] === eff) &&
    tierEntries.length === Object.keys(defaults.modelServiceTiers).length &&
    tierEntries.every(([id, tier]) => defaults.modelServiceTiers[id] === tier)
  return {
    effective: {
      chat,
      roles: roles((r) => {
        const ov = stored.roleOverrides[r]
        const mid = ov.modelId ?? chat.modelId
        return assign(mid, ov.reasoningEffort ?? effortFor(stored, defaults, mid), ov.serviceTier)
      })
    },
    atDefaults: {
      chat: sameChat,
      roles: ROLES.every(
        (r) =>
          stored.roleOverrides[r].modelId === defaults.roleOverrides[r].modelId &&
          stored.roleOverrides[r].reasoningEffort === defaults.roleOverrides[r].reasoningEffort &&
          stored.roleOverrides[r].serviceTier === defaults.roleOverrides[r].serviceTier
      )
    },
    chatModelId: stored.chatModelId,
    modelReasoningEfforts: effectiveEfforts,
    modelServiceTiers: effectiveTiers,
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
  const tiers = { ...stored.modelServiceTiers }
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
      case MODEL_SETTINGS_CHANGE.modelServiceTier: {
        const tier = ch.serviceTier.kind === SERVICE_TIER_TARGET.tier ? ch.serviceTier.tier : null
        check = validTarget(runtime, ch.modelId, null, tier)
        if (Result.isSuccess(check)) {
          if (tier === null) delete tiers[ch.modelId]
          else tiers[ch.modelId] = tier
        }
        break
      }
      case MODEL_SETTINGS_CHANGE.roleModel:
      case MODEL_SETTINGS_CHANGE.roleReasoning:
      case MODEL_SETTINGS_CHANGE.roleServiceTier: {
        const prev = overrides[ch.role]
        let mid = prev.modelId
        let eff: string | null = prev.reasoningEffort
        let tier: ElevatedServiceTier | null = prev.serviceTier
        if (ch.kind === MODEL_SETTINGS_CHANGE.roleModel) {
          mid = ch.model.kind === MODEL_TARGET.model ? ch.model.modelId : null
          eff = mid !== null && mid === prev.modelId ? prev.reasoningEffort : null
          tier = mid !== null && mid === prev.modelId ? prev.serviceTier : null
        } else if (ch.kind === MODEL_SETTINGS_CHANGE.roleReasoning) {
          eff = ch.reasoning.kind === REASONING_TARGET.effort ? ch.reasoning.effort : null
        } else {
          tier = ch.serviceTier.kind === SERVICE_TIER_TARGET.tier ? ch.serviceTier.tier : null
        }
        if (mid !== null || eff !== null || tier !== null)
          check = validTarget(runtime, mid ?? chatModelId, eff, tier)
        if (Result.isSuccess(check)) overrides[ch.role] = assign(mid, eff, tier)
        break
      }
    }
    if (Result.isFailure(check)) return Result.fail(check.failure)
  }
  return Result.succeed({
    chatModelId,
    modelReasoningEfforts: efforts,
    modelServiceTiers: tiers,
    roleOverrides: overrides
  })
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
  const tier =
    selected.serviceTier !== null && (def.serviceTiers ?? []).includes(selected.serviceTier)
      ? selected.serviceTier
      : null
  return Result.succeed(assign(selected.modelId, eff, tier))
}

export const selectModel = (
  stored: PersistedModelSettings,
  override: string | null,
  runtime: ModelSettingsRuntime
): Result.Result<ModelAssignment, SettingsFault> => {
  const modelId = override ?? stored.chatModelId
  return resolveAssign(
    assign(
      modelId,
      effortFor(stored, runtime.defaults, modelId),
      serviceTierFor(stored, runtime.defaults, modelId)
    ),
    runtime
  )
}

export const selectRole = (
  stored: PersistedModelSettings,
  role: ModelRole,
  runtime: ModelSettingsRuntime
): Result.Result<ModelAssignment, SettingsFault> =>
  resolveAssign(snapshot(stored, runtime.defaults).effective.roles[role], runtime)
