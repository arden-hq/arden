import { projectedDecoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  EMBEDDING_MODEL_CHOICE,
  EmbeddingIndexStatusResponseSchema,
  EmbeddingModelChoiceRequestSchema,
  mapStatus,
  type EmbeddingModelChoice
} from "./schema.js"

export * from "./schema.js"

const encodeModelChoiceWire = strictEncoderFor(
  EmbeddingModelChoiceRequestSchema,
  "Invalid embedding model choice"
)

export const embeddingDecoders = {
  status: projectedDecoderFor(
    EmbeddingIndexStatusResponseSchema,
    mapStatus,
    "Invalid embedding index status"
  )
} as const

export const embeddingRequests = {
  model: (value: EmbeddingModelChoice): string =>
    encodeModelChoiceWire(
      value.kind === EMBEDDING_MODEL_CHOICE.off
        ? { model_id: null, keep_index: value.keepIndex }
        : { model_id: value.modelId }
    )
} as const

export const embeddingRoutes = {
  status: "/embeddings/status",
  model: "/embeddings/model",
  pause: "/embeddings/pause",
  resume: "/embeddings/resume",
  cancel: "/embeddings/cancel"
}
