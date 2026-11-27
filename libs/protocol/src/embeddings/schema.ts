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

export interface EmbeddingModelInfo {
  readonly model_id: string
  readonly dimensions: number
}

export interface EmbeddingStoredIndex {
  readonly model_id: string
  readonly role: "serving" | "building"
  readonly bytes: number
}

export type EmbeddingModelRef =
  | { readonly kind: typeof EMBEDDING_MODEL_REF.none }
  | { readonly kind: typeof EMBEDDING_MODEL_REF.model; readonly model_id: string }

export type EmbeddingEta =
  | { readonly kind: typeof EMBEDDING_ETA.estimating }
  | { readonly kind: typeof EMBEDDING_ETA.estimated; readonly seconds: number }

interface EmbeddingCatalogFields {
  readonly models: readonly EmbeddingModelInfo[]
  readonly indexes: readonly EmbeddingStoredIndex[]
}

interface EmbeddingProgressFields extends EmbeddingCatalogFields {
  readonly model_id: string
  readonly indexed_pages: number
  readonly total_pages: number
}

export type EmbeddingIndexStatus =
  | ({
      readonly state: typeof EMBEDDING_STATE.off
      readonly kept: EmbeddingModelRef
    } & EmbeddingCatalogFields)
  | ({
      readonly state: typeof EMBEDDING_STATE.unavailable
      readonly model_id: string
    } & EmbeddingCatalogFields)
  | ({ readonly state: typeof EMBEDDING_STATE.done } & EmbeddingProgressFields)
  | ({
      readonly state: typeof EMBEDDING_STATE.indexing
      readonly previous: EmbeddingModelRef
      readonly started_at: string
      readonly phase: "loading" | "pages"
      readonly eta: EmbeddingEta
    } & EmbeddingProgressFields)
  | ({
      readonly state: typeof EMBEDDING_STATE.paused
      readonly previous: EmbeddingModelRef
      readonly started_at: string
    } & EmbeddingProgressFields)
  | ({
      readonly state: typeof EMBEDDING_STATE.failed
      readonly previous: EmbeddingModelRef
      readonly error: string
    } & EmbeddingProgressFields)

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
