import {
  ELEVATED_SERVICE_TIER,
  SERVICE_TIER,
  type ModelAssignment
} from "@arden-hq/protocol/models"
import { Effect, Schema } from "effect"

const TextSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512))
const EffortSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128))
const ServiceTierSchema = Schema.Literals(Object.values(SERVICE_TIER))
const ElevatedServiceTierSchema = Schema.Literals(Object.values(ELEVATED_SERVICE_TIER))
const PositiveIntSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

const DEFAULT_COMPACTION_SHARE = 0.8
const MIN_OUTPUT_HEADROOM_TOKENS = 4_096

export const defaultContextLimits = (
  hardLimit: number,
  outputCap?: number | undefined
): ModelDefinition["context"] => {
  const reserved = Math.min(
    Math.floor(hardLimit * (1 - DEFAULT_COMPACTION_SHARE)),
    Math.max(
      MIN_OUTPUT_HEADROOM_TOKENS,
      outputCap ?? Math.floor(hardLimit * (1 - DEFAULT_COMPACTION_SHARE))
    )
  )
  const shareTrigger = Math.floor(hardLimit * DEFAULT_COMPACTION_SHARE)
  const headroomTrigger = Math.max(1, hardLimit - reserved)
  return {
    hardLimit,
    compactionTrigger: Math.max(1, Math.min(shareTrigger, headroomTrigger)),
    ...(outputCap === undefined ? {} : { outputCap })
  }
}

export const effectiveCompactionTrigger = ({
  hardLimit,
  compactionTrigger,
  outputCap,
  pinnedTokens = 0
}: {
  readonly hardLimit: number
  readonly compactionTrigger: number
  readonly outputCap?: number | undefined
  readonly pinnedTokens?: number | undefined
}): number => {
  const maxHeadroom = Math.floor(hardLimit / 4)
  const reservedOutput = Math.min(
    maxHeadroom,
    Math.max(MIN_OUTPUT_HEADROOM_TOKENS, outputCap ?? MIN_OUTPUT_HEADROOM_TOKENS)
  )
  const ceiling = Math.max(1, hardLimit - reservedOutput - Math.max(0, pinnedTokens))
  return Math.max(1, Math.min(compactionTrigger, ceiling))
}

const ModelContextLimitsSchema = Schema.Struct({
  hardLimit: PositiveIntSchema,
  compactionTrigger: PositiveIntSchema,
  outputCap: Schema.optionalKey(PositiveIntSchema)
}).check(
  Schema.makeFilter((limits) =>
    limits.compactionTrigger <= limits.hardLimit
      ? undefined
      : "compactionTrigger must not exceed hardLimit"
  )
)

const ModelDefinitionSchema = Schema.Struct({
  id: TextSchema,
  name: TextSchema,
  provider: Schema.Struct({ id: TextSchema, name: TextSchema }),
  reasoningEfforts: Schema.UniqueArray(EffortSchema),
  serviceTiers: Schema.optionalKey(Schema.UniqueArray(ServiceTierSchema)),
  context: ModelContextLimitsSchema
})

const ModelAssignmentSchema = Schema.Struct({
  modelId: Schema.NullOr(TextSchema),
  reasoningEffort: Schema.NullOr(EffortSchema),
  serviceTier: Schema.optionalKey(Schema.NullOr(ElevatedServiceTierSchema))
})

const ModelHostDefaultsSchema = Schema.Struct({
  chatModelId: Schema.NullOr(TextSchema),
  reasoningEfforts: Schema.Record(TextSchema, EffortSchema),
  serviceTiers: Schema.optionalKey(Schema.Record(TextSchema, ElevatedServiceTierSchema)),
  roles: Schema.Struct({
    background: ModelAssignmentSchema,
    helper: ModelAssignmentSchema,
    aside: Schema.optionalKey(ModelAssignmentSchema)
  })
})

const ModelHostSchema = Schema.Struct({
  models: Schema.Array(ModelDefinitionSchema),
  defaults: ModelHostDefaultsSchema
}).check(
  Schema.makeFilter((host) => {
    const models = new Map(host.models.map((model) => [model.id, model]))
    if (models.size !== host.models.length) {
      return { path: ["models"], issue: "model IDs must be unique" }
    }
    const providers = new Map<string, string>()
    for (const model of host.models) {
      const providerName = providers.get(model.provider.id)
      if (providerName !== undefined && providerName !== model.provider.name) {
        return { path: ["models"], issue: `provider ${model.provider.id} must have one name` }
      }
      providers.set(model.provider.id, model.provider.name)
    }
    if (host.defaults.chatModelId !== null && !models.has(host.defaults.chatModelId)) {
      return { path: ["defaults", "chatModelId"], issue: "must reference a host model" }
    }
    for (const [modelId, effort] of Object.entries(host.defaults.reasoningEfforts)) {
      const model = models.get(modelId)
      if (model === undefined) {
        return {
          path: ["defaults", "reasoningEfforts", modelId],
          issue: "must reference a host model"
        }
      }
      if (!model.reasoningEfforts.includes(effort)) {
        return {
          path: ["defaults", "reasoningEfforts", modelId],
          issue: "must be supported by the model"
        }
      }
    }
    for (const [modelId, tier] of Object.entries(host.defaults.serviceTiers ?? {})) {
      const model = models.get(modelId)
      if (model === undefined) {
        return {
          path: ["defaults", "serviceTiers", modelId],
          issue: "must reference a host model"
        }
      }
      if (!(model.serviceTiers ?? []).includes(tier)) {
        return {
          path: ["defaults", "serviceTiers", modelId],
          issue: "must be supported by the model"
        }
      }
    }
    for (const [role, assignment] of Object.entries(host.defaults.roles)) {
      if (assignment === undefined) continue
      if (assignment.modelId === null) {
        if (assignment.reasoningEffort !== null) {
          return {
            path: ["defaults", "roles", role, "reasoningEffort"],
            issue: "requires a role model"
          }
        }
        if (assignment.serviceTier != null) {
          return {
            path: ["defaults", "roles", role, "serviceTier"],
            issue: "requires a role model"
          }
        }
        continue
      }
      const model = models.get(assignment.modelId)
      if (model === undefined) {
        return {
          path: ["defaults", "roles", role, "modelId"],
          issue: "must reference a host model"
        }
      }
      if (
        assignment.reasoningEffort !== null &&
        !model.reasoningEfforts.includes(assignment.reasoningEffort)
      ) {
        return {
          path: ["defaults", "roles", role, "reasoningEffort"],
          issue: "must be supported by the role model"
        }
      }
      if (
        assignment.serviceTier != null &&
        !(model.serviceTiers ?? []).includes(assignment.serviceTier)
      ) {
        return {
          path: ["defaults", "roles", role, "serviceTier"],
          issue: "must be supported by the role model"
        }
      }
    }
    return undefined
  })
)

export type ModelDefinition = typeof ModelDefinitionSchema.Type
export type ModelHost = typeof ModelHostSchema.Type

export const MODEL_HOST_SOURCE = { ready: "ready", discovering: "discovering" } as const

export type ModelHostSource =
  | { readonly kind: typeof MODEL_HOST_SOURCE.ready; readonly host: ModelHost }
  | { readonly kind: typeof MODEL_HOST_SOURCE.discovering; readonly host: Promise<ModelHost> }

const NO_MODEL_ASSIGNMENT: ModelAssignment = {
  modelId: null,
  reasoningEffort: null,
  serviceTier: null
}

const EMPTY_MODEL_HOST: ModelHost = {
  models: [],
  defaults: {
    chatModelId: null,
    reasoningEfforts: {},
    roles: {
      background: NO_MODEL_ASSIGNMENT,
      helper: NO_MODEL_ASSIGNMENT,
      aside: NO_MODEL_ASSIGNMENT
    }
  }
}

export const EMPTY_MODEL_HOST_SOURCE: ModelHostSource = { kind: "ready", host: EMPTY_MODEL_HOST }

export const decodeModelHost = (value: unknown): Effect.Effect<ModelHost, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(ModelHostSchema)(value, { onExcessProperty: "error" })

export const decodeModelHostSource = (
  input: ModelHost | Promise<ModelHost> | undefined
): Effect.Effect<ModelHostSource, Schema.SchemaError> =>
  input instanceof Promise
    ? Effect.succeed({ kind: "discovering", host: input })
    : decodeModelHost(input ?? EMPTY_MODEL_HOST).pipe(
        Effect.map((host) => ({ kind: "ready", host }))
      )
