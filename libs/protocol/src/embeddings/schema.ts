import { Schema } from "effect"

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

const ModelIdSchema = Schema.NonEmptyString.check(Schema.isMaxLength(512))

export const EmbeddingModelChoiceRequestSchema = Schema.Union([
  Schema.Struct({ model_id: ModelIdSchema }),
  Schema.Struct({ model_id: Schema.Null, keep_index: Schema.Boolean })
])

export type EmbeddingModelChoice = typeof EmbeddingModelChoiceRequestSchema.Type

const EmbeddingModelInfoSchema = Schema.Struct({
  model_id: Schema.String,
  dimensions: Schema.Number
})

const EmbeddingStoredIndexSchema = Schema.Struct({
  model_id: Schema.String,
  role: Schema.Literals(["serving", "building"]),
  bytes: Schema.Number
})

const EmbeddingModelRefSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_MODEL_REF.none) }),
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_MODEL_REF.model), model_id: Schema.String })
])

const EmbeddingEtaSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_ETA.estimating) }),
  Schema.Struct({ kind: Schema.Literal(EMBEDDING_ETA.estimated), seconds: Schema.Number })
])

const catalogFields = {
  models: Schema.Array(EmbeddingModelInfoSchema),
  indexes: Schema.Array(EmbeddingStoredIndexSchema)
}

const progressFields = {
  ...catalogFields,
  model_id: Schema.String,
  indexed_pages: Schema.Number,
  total_pages: Schema.Number
}

export const EmbeddingIndexStatusSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal(EMBEDDING_STATE.off),
    kept: EmbeddingModelRefSchema,
    ...catalogFields
  }),
  Schema.Struct({
    state: Schema.Literal(EMBEDDING_STATE.unavailable),
    model_id: Schema.String,
    ...catalogFields
  }),
  Schema.Struct({ state: Schema.Literal(EMBEDDING_STATE.done), ...progressFields }),
  Schema.Struct({
    state: Schema.Literal(EMBEDDING_STATE.indexing),
    previous: EmbeddingModelRefSchema,
    started_at: Schema.String,
    phase: Schema.Literals(["loading", "pages"]),
    eta: EmbeddingEtaSchema,
    ...progressFields
  }),
  Schema.Struct({
    state: Schema.Literal(EMBEDDING_STATE.paused),
    previous: EmbeddingModelRefSchema,
    started_at: Schema.String,
    ...progressFields
  }),
  Schema.Struct({
    state: Schema.Literal(EMBEDDING_STATE.failed),
    previous: EmbeddingModelRefSchema,
    error: Schema.String,
    ...progressFields
  })
])

export type EmbeddingModelInfo = typeof EmbeddingModelInfoSchema.Type
export type EmbeddingStoredIndex = typeof EmbeddingStoredIndexSchema.Type
export type EmbeddingModelRef = typeof EmbeddingModelRefSchema.Type
export type EmbeddingEta = typeof EmbeddingEtaSchema.Type
export type EmbeddingIndexStatus = typeof EmbeddingIndexStatusSchema.Type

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
      return status.model_id === modelId
    case EMBEDDING_STATE.indexing:
    case EMBEDDING_STATE.paused:
    case EMBEDDING_STATE.failed:
      return (
        status.model_id === modelId ||
        (status.previous.kind === EMBEDDING_MODEL_REF.model && status.previous.model_id === modelId)
      )
  }
}
