import { Effect, Schema } from "effect"
import { strict } from "../common/boundary.js"
import type { Mapped } from "../common/json.js"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../common/schema.js"

export const EMBEDDING_STATE = {
  off: "off",
  unavailable: "unavailable",
  done: "done",
  indexing: "indexing",
  paused: "paused",
  failed: "failed"
} as const
export const EMBEDDING_MODEL_REF = { none: "none", model: "model" } as const
export const EMBEDDING_ETA = { estimating: "estimating", estimated: "estimated" } as const
export const EMBEDDING_MODEL_CHOICE = { model: "model", off: "off" } as const
export type EmbeddingModelChoiceKind =
  (typeof EMBEDDING_MODEL_CHOICE)[keyof typeof EMBEDDING_MODEL_CHOICE]

export type EmbeddingIndexState = (typeof EMBEDDING_STATE)[keyof typeof EMBEDDING_STATE]
export type EmbeddingIndexRole = "serving" | "building"
export type EmbeddingPhase = "loading" | "pages"

const ModelIdSchema = Schema.NonEmptyString.check(Schema.isMaxLength(512))
const ErrorTextSchema = Schema.NonEmptyString.check(Schema.isMaxLength(4_096))

const ModelInfoWireSchema = Schema.Struct({
  model_id: ModelIdSchema,
  dimensions: Schema.Int.check(Schema.isGreaterThan(0))
})

const StoredIndexWireSchema = Schema.Struct({
  model_id: ModelIdSchema,
  role: Schema.Literals(["serving", "building"] as const),
  bytes: NonNegativeIntSchema
})

const catalog = {
  models: Schema.Array(ModelInfoWireSchema),
  indexes: Schema.Array(StoredIndexWireSchema)
}

const progress = {
  model_id: ModelIdSchema,
  indexed_pages: NonNegativeIntSchema,
  total_pages: NonNegativeIntSchema,
  ...catalog
}

const ModelRefWireSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_MODEL_REF.none) }),
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_MODEL_REF.model), model_id: ModelIdSchema })
])

const EtaSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_ETA.estimating) }),
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_ETA.estimated), seconds: NonNegativeIntSchema })
])

const pagesWithinTotal = Schema.makeFilter(
  (status: { readonly indexed_pages: number; readonly total_pages: number }) =>
    status.indexed_pages > status.total_pages
      ? { path: ["indexed_pages"], issue: "must not exceed total_pages" }
      : undefined
)

export const EmbeddingIndexStatusResponseSchema = Schema.Union([
  withExtras({ state: Schema.Literal(EMBEDDING_STATE.off), kept: ModelRefWireSchema, ...catalog }),
  withExtras({
    state: Schema.Literal(EMBEDDING_STATE.unavailable),
    model_id: ModelIdSchema,
    ...catalog
  }),
  withExtras({ state: Schema.Literal(EMBEDDING_STATE.done), ...progress }).check(pagesWithinTotal),
  withExtras({
    state: Schema.Literal(EMBEDDING_STATE.indexing),
    ...progress,
    previous: ModelRefWireSchema,
    started_at: IsoDateTimeStringSchema,
    phase: Schema.Literals(["loading", "pages"] as const),
    eta: EtaSchema
  }).check(pagesWithinTotal),
  withExtras({
    state: Schema.Literal(EMBEDDING_STATE.paused),
    ...progress,
    previous: ModelRefWireSchema,
    started_at: IsoDateTimeStringSchema
  }).check(pagesWithinTotal),
  withExtras({
    state: Schema.Literal(EMBEDDING_STATE.failed),
    ...progress,
    previous: ModelRefWireSchema,
    error: ErrorTextSchema
  }).check(pagesWithinTotal)
])

export type EmbeddingEta = typeof EtaSchema.Type
type EmbeddingIndexStatusWire = typeof EmbeddingIndexStatusResponseSchema.Type
type ModelRefWire = typeof ModelRefWireSchema.Type

const modelRefFromWire = (ref: ModelRefWire) =>
  ref.kind === EMBEDDING_MODEL_REF.model ? { kind: ref.kind, modelId: ref.model_id } : ref

const modelInfoFromWire = (model: typeof ModelInfoWireSchema.Type) => ({
  modelId: model.model_id,
  dimensions: model.dimensions
})

const storedIndexFromWire = (index: typeof StoredIndexWireSchema.Type) => ({
  modelId: index.model_id,
  role: index.role,
  bytes: index.bytes
})

const mapStatusValue = (status: EmbeddingIndexStatusWire) => {
  const models = status.models.map(modelInfoFromWire)
  const indexes = status.indexes.map(storedIndexFromWire)
  switch (status.state) {
    case EMBEDDING_STATE.off:
      return { state: status.state, kept: modelRefFromWire(status.kept), models, indexes }
    case EMBEDDING_STATE.unavailable:
      return { state: status.state, modelId: status.model_id, models, indexes }
    case EMBEDDING_STATE.done:
      return {
        state: status.state,
        modelId: status.model_id,
        indexedPages: status.indexed_pages,
        totalPages: status.total_pages,
        models,
        indexes
      }
    case EMBEDDING_STATE.indexing:
      return {
        state: status.state,
        modelId: status.model_id,
        previous: modelRefFromWire(status.previous),
        indexedPages: status.indexed_pages,
        totalPages: status.total_pages,
        startedAt: status.started_at,
        phase: status.phase,
        eta: status.eta,
        models,
        indexes
      }
    case EMBEDDING_STATE.paused:
      return {
        state: status.state,
        modelId: status.model_id,
        previous: modelRefFromWire(status.previous),
        indexedPages: status.indexed_pages,
        totalPages: status.total_pages,
        startedAt: status.started_at,
        models,
        indexes
      }
    case EMBEDDING_STATE.failed:
      return {
        state: status.state,
        modelId: status.model_id,
        previous: modelRefFromWire(status.previous),
        indexedPages: status.indexed_pages,
        totalPages: status.total_pages,
        error: status.error,
        models,
        indexes
      }
  }
}

export const EmbeddingModelChoiceRequestSchema = Schema.Union([
  Schema.Struct({ model_id: ModelIdSchema }),
  Schema.Struct({ model_id: Schema.Null, keep_index: Schema.Boolean })
])

const modelChoiceFromWire = (choice: typeof EmbeddingModelChoiceRequestSchema.Type) =>
  "keep_index" in choice
    ? { kind: EMBEDDING_MODEL_CHOICE.off, keepIndex: choice.keep_index }
    : { kind: EMBEDDING_MODEL_CHOICE.model, modelId: choice.model_id }

export type EmbeddingModelInfo = Mapped<typeof modelInfoFromWire>
export type EmbeddingStoredIndex = Mapped<typeof storedIndexFromWire>
export type EmbeddingModelRef = Mapped<typeof modelRefFromWire>
export type EmbeddingIndexStatus = Mapped<typeof mapStatusValue>
export type EmbeddingModelChoice = Mapped<typeof modelChoiceFromWire>

export const isEmbeddingSearchStopped = (
  status: EmbeddingIndexStatus
): status is Extract<
  EmbeddingIndexStatus,
  { readonly state: typeof EMBEDDING_STATE.off | typeof EMBEDDING_STATE.unavailable }
> => status.state === EMBEDDING_STATE.off || status.state === EMBEDDING_STATE.unavailable

export const embeddingSearchUsesModel = (
  status: EmbeddingIndexStatus,
  modelId: string
): boolean => {
  switch (status.state) {
    case EMBEDDING_STATE.off:
    case EMBEDDING_STATE.unavailable:
      return false
    case EMBEDDING_STATE.done:
      return status.modelId === modelId
    case EMBEDDING_STATE.indexing:
    case EMBEDDING_STATE.paused:
    case EMBEDDING_STATE.failed:
      return (
        status.modelId === modelId ||
        (status.previous.kind === EMBEDDING_MODEL_REF.model && status.previous.modelId === modelId)
      )
  }
}

const modelRefToWire = (ref: EmbeddingModelRef): ModelRefWire =>
  ref.kind === EMBEDDING_MODEL_REF.model ? { kind: ref.kind, model_id: ref.modelId } : ref

export const mapStatus = (status: EmbeddingIndexStatusWire): EmbeddingIndexStatus =>
  mapStatusValue(status)

export const embeddingStatusResponse = (status: EmbeddingIndexStatus): EmbeddingIndexStatusWire => {
  const models = status.models.map((model) => ({
    model_id: model.modelId,
    dimensions: model.dimensions
  }))
  const indexes = status.indexes.map((index) => ({
    model_id: index.modelId,
    role: index.role,
    bytes: index.bytes
  }))
  switch (status.state) {
    case EMBEDDING_STATE.off:
      return { state: status.state, kept: modelRefToWire(status.kept), models, indexes }
    case EMBEDDING_STATE.unavailable:
      return { state: status.state, model_id: status.modelId, models, indexes }
    case EMBEDDING_STATE.done:
      return {
        state: status.state,
        model_id: status.modelId,
        indexed_pages: status.indexedPages,
        total_pages: status.totalPages,
        models,
        indexes
      }
    case EMBEDDING_STATE.indexing:
      return {
        state: status.state,
        model_id: status.modelId,
        previous: modelRefToWire(status.previous),
        indexed_pages: status.indexedPages,
        total_pages: status.totalPages,
        started_at: status.startedAt,
        phase: status.phase,
        eta: status.eta,
        models,
        indexes
      }
    case EMBEDDING_STATE.paused:
      return {
        state: status.state,
        model_id: status.modelId,
        previous: modelRefToWire(status.previous),
        indexed_pages: status.indexedPages,
        total_pages: status.totalPages,
        started_at: status.startedAt,
        models,
        indexes
      }
    case EMBEDDING_STATE.failed:
      return {
        state: status.state,
        model_id: status.modelId,
        previous: modelRefToWire(status.previous),
        indexed_pages: status.indexedPages,
        total_pages: status.totalPages,
        error: status.error,
        models,
        indexes
      }
  }
}

export const decodeEmbeddingModelChoiceRequestEffect = (
  value: unknown
): Effect.Effect<EmbeddingModelChoice, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(EmbeddingModelChoiceRequestSchema)(value, strict).pipe(
    Effect.map(modelChoiceFromWire)
  )
