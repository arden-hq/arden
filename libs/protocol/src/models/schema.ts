import { strict } from "../common/boundary.js"
import { Schema, SchemaTransformation } from "effect"
import type { Mapped } from "../common/json.js"
import { withExtras } from "../common/schema.js"

export const MODEL_ROLE = { background: "background", helper: "helper", aside: "aside" } as const
export type ModelRole = (typeof MODEL_ROLE)[keyof typeof MODEL_ROLE]
export const MODEL_RESET_SCOPE = { chat: "chat", roles: "roles" } as const
export type ModelResetScope = (typeof MODEL_RESET_SCOPE)[keyof typeof MODEL_RESET_SCOPE]
export const MODEL_TARGET = { none: "none", chat: "chat", model: "model" } as const
export const REASONING_TARGET = { default: "default", effort: "effort" } as const
export const SERVICE_TIER = {
  standard: "standard",
  fast: "fast",
  ultrafast: "ultrafast"
} as const
export type ServiceTier = (typeof SERVICE_TIER)[keyof typeof SERVICE_TIER]
export const ELEVATED_SERVICE_TIER = {
  fast: "fast",
  ultrafast: "ultrafast"
} as const
export type ElevatedServiceTier = (typeof ELEVATED_SERVICE_TIER)[keyof typeof ELEVATED_SERVICE_TIER]
export const SERVICE_TIER_TARGET = { default: "default", tier: "tier" } as const
export const MODEL_SETTINGS_CHANGE = {
  chatModel: "chat_model",
  modelReasoning: "model_reasoning",
  modelServiceTier: "model_service_tier",
  roleModel: "role_model",
  roleReasoning: "role_reasoning",
  roleServiceTier: "role_service_tier"
} as const

const ModelIdSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512))
const LabelSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512))
const ReasoningEffortSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128))
export const ServiceTierSchema = Schema.Literals(Object.values(SERVICE_TIER))
const ElevatedServiceTierSchema = Schema.Literals(Object.values(ELEVATED_SERVICE_TIER))

const ModelSlotSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MODEL_TARGET.none) }),
  Schema.Struct({ kind: Schema.Literal(MODEL_TARGET.model), model_id: ModelIdSchema })
])
const ReasoningSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(REASONING_TARGET.default) }),
  Schema.Struct({ kind: Schema.Literal(REASONING_TARGET.effort), effort: ReasoningEffortSchema })
])
const ServiceTierTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SERVICE_TIER_TARGET.default) }),
  Schema.Struct({
    kind: Schema.Literal(SERVICE_TIER_TARGET.tier),
    tier: ElevatedServiceTierSchema
  })
])
type ModelSlotWire = typeof ModelSlotSchema.Type
type ReasoningWire = typeof ReasoningSchema.Type
type ServiceTierTargetWire = typeof ServiceTierTargetSchema.Type

export type ReasoningTarget = typeof ReasoningSchema.Type
export type ServiceTierTarget = typeof ServiceTierTargetSchema.Type

const ModelIdsSchema = Schema.UniqueArray(ModelIdSchema)
const NonEmptyModelIdsSchema = Schema.NonEmptyArray(ModelIdSchema).check(Schema.isUnique())
const ReasoningEffortListSchema = Schema.UniqueArray(ReasoningEffortSchema)
const ReasoningEffortsByModelSchema = Schema.Record(ModelIdSchema, ReasoningEffortListSchema)
const SelectedReasoningByModelSchema = Schema.Record(ModelIdSchema, ReasoningEffortSchema)
const ServiceTierListSchema = Schema.UniqueArray(ServiceTierSchema)
const ServiceTiersByModelSchema = Schema.Record(ModelIdSchema, ServiceTierListSchema)
const SelectedServiceTierByModelSchema = Schema.Record(ModelIdSchema, ElevatedServiceTierSchema)

const ModelProviderResponseSchema = withExtras({
  provider: ModelIdSchema,
  label: LabelSchema,
  models: NonEmptyModelIdsSchema
})

export const ModelCatalogResponseSchema = withExtras({
  models: ModelIdsSchema,
  names: Schema.Record(ModelIdSchema, LabelSchema),
  groups: Schema.Array(ModelProviderResponseSchema),
  reasoning_efforts: ReasoningEffortsByModelSchema,
  service_tiers: ServiceTiersByModelSchema
}).check(
  Schema.makeFilter((catalog) => {
    const modelIds = new Set(catalog.models)
    const grouped = new Set<string>()
    const providerIds = new Set<string>()

    for (const group of catalog.groups) {
      if (providerIds.has(group.provider)) {
        return { path: ["groups"], issue: `contains provider more than once: ${group.provider}` }
      }
      providerIds.add(group.provider)
      for (const modelId of group.models) {
        if (!modelIds.has(modelId)) {
          return { path: ["groups"], issue: `contains unknown model: ${modelId}` }
        }
        if (grouped.has(modelId)) {
          return { path: ["groups"], issue: `contains model more than once: ${modelId}` }
        }
        grouped.add(modelId)
      }
    }

    if (grouped.size !== modelIds.size) {
      return { path: ["groups"], issue: "does not cover every model exactly once" }
    }
    for (const modelId of Object.keys(catalog.names)) {
      if (!modelIds.has(modelId)) {
        return { path: ["names", modelId], issue: "does not name a catalog model" }
      }
    }
    for (const modelId of Object.keys(catalog.reasoning_efforts)) {
      if (!modelIds.has(modelId)) {
        return { path: ["reasoning_efforts", modelId], issue: "does not describe a catalog model" }
      }
    }
    for (const modelId of Object.keys(catalog.service_tiers)) {
      if (!modelIds.has(modelId)) {
        return { path: ["service_tiers", modelId], issue: "does not describe a catalog model" }
      }
    }
    return undefined
  })
)

const ModelRoleSelectionResponseSchema = withExtras({
  model: ModelSlotSchema,
  reasoning: ReasoningSchema,
  service_tier: ServiceTierTargetSchema
})

const ModelRolesResponseSchema = Schema.Struct({
  background: ModelRoleSelectionResponseSchema,
  helper: ModelRoleSelectionResponseSchema,
  aside: ModelRoleSelectionResponseSchema
})

export const modelSettingsResponseFields = {
  chat_model: ModelSlotSchema,
  reasoning: ReasoningSchema,
  reasoning_efforts: ReasoningEffortListSchema,
  model_reasoning_efforts: SelectedReasoningByModelSchema,
  service_tier: ServiceTierTargetSchema,
  service_tiers: ServiceTierListSchema,
  model_service_tiers: SelectedServiceTierByModelSchema,
  model_roles: ModelRolesResponseSchema,
  at_defaults: Schema.Struct({ chat: Schema.Boolean, roles: Schema.Boolean })
}

type ModelSettingsWireFields = Schema.Struct<typeof modelSettingsResponseFields>["Type"]

const modelIdOf = (slot: ModelSlotWire): string | null =>
  slot.kind === MODEL_TARGET.model ? slot.model_id : null

const effortOf = (reasoning: ReasoningWire): string | null =>
  reasoning.kind === REASONING_TARGET.effort ? reasoning.effort : null

const serviceTierOfWire = (target: ServiceTierTargetWire): ElevatedServiceTier | null =>
  target.kind === SERVICE_TIER_TARGET.tier ? target.tier : null

export const modelSlotOf = (modelId: string | null): ModelSlotWire =>
  modelId === null ? { kind: MODEL_TARGET.none } : { kind: MODEL_TARGET.model, model_id: modelId }

export const reasoningOf = (effort: string | null): ReasoningWire =>
  effort === null ? { kind: REASONING_TARGET.default } : { kind: REASONING_TARGET.effort, effort }

export const serviceTierOf = (tier: ElevatedServiceTier | null): ServiceTierTargetWire =>
  tier === null ? { kind: SERVICE_TIER_TARGET.default } : { kind: SERVICE_TIER_TARGET.tier, tier }

export const modelSettingsConsistency = Schema.makeFilter((settings: ModelSettingsWireFields) => {
  const roles = settings.model_roles
  const chatModel = modelIdOf(settings.chat_model)
  const chatEffort = effortOf(settings.reasoning)
  const savedEffort =
    chatModel === null ? null : (settings.model_reasoning_efforts[chatModel] ?? null)
  if (chatEffort !== savedEffort) {
    return { path: ["reasoning"], issue: "does not match the selected chat model" }
  }
  if (chatEffort !== null && !settings.reasoning_efforts.includes(chatEffort)) {
    return { path: ["reasoning"], issue: "is not supported by the selected chat model" }
  }

  const chatServiceTier = serviceTierOfWire(settings.service_tier)
  const savedServiceTier =
    chatModel === null ? null : (settings.model_service_tiers[chatModel] ?? null)
  if (chatServiceTier !== savedServiceTier) {
    return { path: ["service_tier"], issue: "does not match the selected chat model" }
  }
  if (chatServiceTier !== null && !settings.service_tiers.includes(chatServiceTier)) {
    return { path: ["service_tier"], issue: "is not supported by the selected chat model" }
  }

  for (const [role, selection] of Object.entries(roles)) {
    if (modelIdOf(selection.model) === null && effortOf(selection.reasoning) !== null) {
      return { path: ["model_roles", role, "reasoning"], issue: "requires a model" }
    }
    if (modelIdOf(selection.model) === null && serviceTierOfWire(selection.service_tier) !== null) {
      return { path: ["model_roles", role, "service_tier"], issue: "requires a model" }
    }
  }
  return undefined
})

export const ModelSettingsResponseSchema = withExtras(modelSettingsResponseFields).check(
  modelSettingsConsistency
)

const RoleSchema = Schema.Literals(Object.values(MODEL_ROLE))

const ModelSettingsChangeRequestSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MODEL_SETTINGS_CHANGE.chatModel), model: ModelSlotSchema }),
  Schema.Struct({
    kind: Schema.Literal(MODEL_SETTINGS_CHANGE.modelReasoning),
    model_id: ModelIdSchema,
    reasoning: ReasoningSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(MODEL_SETTINGS_CHANGE.modelServiceTier),
    model_id: ModelIdSchema,
    service_tier: ServiceTierTargetSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(MODEL_SETTINGS_CHANGE.roleModel),
    role: RoleSchema,
    model: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(MODEL_TARGET.chat) }),
      Schema.Struct({ kind: Schema.Literal(MODEL_TARGET.model), model_id: ModelIdSchema })
    ])
  }),
  Schema.Struct({
    kind: Schema.Literal(MODEL_SETTINGS_CHANGE.roleReasoning),
    role: RoleSchema,
    reasoning: ReasoningSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(MODEL_SETTINGS_CHANGE.roleServiceTier),
    role: RoleSchema,
    service_tier: ServiceTierTargetSchema
  })
])

export const ModelSettingsPatchRequestSchema = Schema.Struct({
  changes: Schema.NonEmptyArray(ModelSettingsChangeRequestSchema)
}).annotate({ parseOptions: strict })

type ModelProviderWire = typeof ModelProviderResponseSchema.Type
type ModelCatalogWire = typeof ModelCatalogResponseSchema.Type
type ModelSettingsPatchRequestWire = typeof ModelSettingsPatchRequestSchema.Type
type ModelSettingsChangeWire = typeof ModelSettingsChangeRequestSchema.Type

const mapModel = (catalog: ModelCatalogWire, modelId: string) => ({
  id: modelId,
  name: catalog.names[modelId] ?? modelId,
  reasoningEfforts: catalog.reasoning_efforts[modelId] ?? [],
  serviceTiers: catalog.service_tiers[modelId] ?? []
})

const mapProvider = (catalog: ModelCatalogWire, group: ModelProviderWire) => {
  const { provider, label, models, id: _id, name: _name, ...extras } = group
  return {
    ...extras,
    id: provider,
    name: label,
    models: models.map((modelId) => mapModel(catalog, modelId))
  }
}

const mapCatalogValue = (catalog: ModelCatalogWire) => {
  const {
    models: _models,
    names: _names,
    groups,
    reasoning_efforts: _reasoningEfforts,
    service_tiers: _serviceTiers,
    providers: _providers,
    ...extras
  } = catalog
  return { ...extras, providers: groups.map((group) => mapProvider(catalog, group)) }
}

const effectiveAssignment = (
  modelId: string | null,
  override: string | null,
  modelDefaults: Readonly<Record<string, string>>,
  serviceTier: ElevatedServiceTier | null
) => ({
  modelId,
  reasoningEffort: override ?? (modelId === null ? null : (modelDefaults[modelId] ?? null)),
  serviceTier
})

const mapSettingsValue = (settings: ModelSettingsWireFields) => ({
  chat: effectiveAssignment(
    modelIdOf(settings.chat_model),
    effortOf(settings.reasoning),
    settings.model_reasoning_efforts,
    serviceTierOfWire(settings.service_tier)
  ),
  roles: Object.fromEntries(
    Object.entries(settings.model_roles).map(([role, selection]) => [
      role,
      effectiveAssignment(
        modelIdOf(selection.model),
        effortOf(selection.reasoning),
        settings.model_reasoning_efforts,
        serviceTierOfWire(selection.service_tier)
      )
    ])
  ) as Readonly<Record<ModelRole, ModelAssignment>>,
  chatReasoningEfforts: settings.reasoning_efforts,
  reasoningByModel: settings.model_reasoning_efforts,
  chatServiceTiers: settings.service_tiers,
  serviceTierByModel: settings.model_service_tiers,
  atDefaults: settings.at_defaults
})

const changeFromWire = (change: ModelSettingsChangeWire) => {
  switch (change.kind) {
    case MODEL_SETTINGS_CHANGE.chatModel:
      return {
        kind: change.kind,
        model:
          change.model.kind === MODEL_TARGET.model
            ? { kind: change.model.kind, modelId: change.model.model_id }
            : { kind: change.model.kind }
      }
    case MODEL_SETTINGS_CHANGE.modelReasoning:
      return { kind: change.kind, modelId: change.model_id, reasoning: change.reasoning }
    case MODEL_SETTINGS_CHANGE.modelServiceTier:
      return { kind: change.kind, modelId: change.model_id, serviceTier: change.service_tier }
    case MODEL_SETTINGS_CHANGE.roleModel:
      return {
        kind: change.kind,
        role: change.role,
        model:
          change.model.kind === MODEL_TARGET.model
            ? { kind: change.model.kind, modelId: change.model.model_id }
            : { kind: change.model.kind }
      }
    case MODEL_SETTINGS_CHANGE.roleReasoning:
      return { kind: change.kind, role: change.role, reasoning: change.reasoning }
    case MODEL_SETTINGS_CHANGE.roleServiceTier:
      return { kind: change.kind, role: change.role, serviceTier: change.service_tier }
  }
}

export type ModelOption = Mapped<typeof mapModel>
export type ModelProvider = Mapped<typeof mapProvider>
export type ModelCatalog = Mapped<typeof mapCatalogValue>
export type ModelAssignment = Mapped<typeof effectiveAssignment>
export type ModelSettingsResponse = Mapped<typeof mapSettingsValue>
export type ModelSettings = Pick<ModelSettingsResponse, "chat" | "roles">
export type ModelSettingsChange = Mapped<typeof changeFromWire>
export type ModelSettingsPatch = ReadonlyArray<ModelSettingsChange>

export const mapCatalog = (catalog: ModelCatalogWire): ModelCatalog => mapCatalogValue(catalog)
export const mapSettings = (settings: ModelSettingsWireFields): ModelSettingsResponse =>
  mapSettingsValue(settings)

export const changeToWire = (change: ModelSettingsChange): ModelSettingsChangeWire => {
  switch (change.kind) {
    case MODEL_SETTINGS_CHANGE.chatModel:
      return {
        kind: change.kind,
        model:
          change.model.kind === MODEL_TARGET.model
            ? { kind: change.model.kind, model_id: change.model.modelId }
            : { kind: change.model.kind }
      }
    case MODEL_SETTINGS_CHANGE.modelReasoning:
      return { kind: change.kind, model_id: change.modelId, reasoning: change.reasoning }
    case MODEL_SETTINGS_CHANGE.modelServiceTier:
      return { kind: change.kind, model_id: change.modelId, service_tier: change.serviceTier }
    case MODEL_SETTINGS_CHANGE.roleModel:
      return {
        kind: change.kind,
        role: change.role,
        model:
          change.model.kind === MODEL_TARGET.model
            ? { kind: change.model.kind, model_id: change.model.modelId }
            : { kind: change.model.kind }
      }
    case MODEL_SETTINGS_CHANGE.roleReasoning:
      return { kind: change.kind, role: change.role, reasoning: change.reasoning }
    case MODEL_SETTINGS_CHANGE.roleServiceTier:
      return { kind: change.kind, role: change.role, service_tier: change.serviceTier }
  }
}

export const toModelSettingsPatch = (patch: ModelSettingsPatchRequestWire): ModelSettingsPatch =>
  patch.changes.map(changeFromWire)

export const ModelResetRequestSchema = Schema.Struct({
  scope: Schema.Literals(Object.values(MODEL_RESET_SCOPE))
})

export const TRANSCRIBE_MAX_BYTES = 25 * 1024 * 1024

const AudioMediaTypeSchema = Schema.Literals([
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav"
])

export const TRANSCRIBE_ENGINE = { chatgpt: "chatgpt", openai: "openai" } as const
export type TranscribeEngine = (typeof TRANSCRIBE_ENGINE)[keyof typeof TRANSCRIBE_ENGINE]

export const TranscribeInputSchema = Schema.Struct({
  media_type: AudioMediaTypeSchema,
  engine: Schema.Literals(Object.values(TRANSCRIBE_ENGINE)),
  data: Schema.toEncoded(Schema.Uint8ArrayFromBase64)
    .check(Schema.isMinLength(1), Schema.isMaxLength(Math.ceil(TRANSCRIBE_MAX_BYTES / 3) * 4))
    .pipe(
      Schema.decodeTo(
        Schema.Uint8Array.check(Schema.isMinLength(1), Schema.isMaxLength(TRANSCRIBE_MAX_BYTES)),
        SchemaTransformation.uint8ArrayFromBase64String
      )
    )
})

export const TranscribeResponseSchema = Schema.Struct({ text: Schema.String })

export type ModelSettingsWire = typeof ModelSettingsResponseSchema.Type
