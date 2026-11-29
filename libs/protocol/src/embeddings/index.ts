import { decoderFor, strictEncoderFor } from "../common/boundary.js"
import { EmbeddingIndexStatusSchema, EmbeddingModelChoiceRequestSchema } from "./schema.js"

export * from "./schema.js"

export const embeddingDecoders = {
  status: decoderFor(EmbeddingIndexStatusSchema, "Invalid embedding index status")
} as const

export const embeddingRequests = {
  model: strictEncoderFor(EmbeddingModelChoiceRequestSchema, "Invalid embedding model choice")
} as const

export const embeddingRoutes = {
  status: "/embeddings/status",
  model: "/embeddings/model",
  pause: "/embeddings/pause",
  resume: "/embeddings/resume",
  cancel: "/embeddings/cancel"
}
