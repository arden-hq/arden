import { strictEncoderFor } from "../common/boundary.js"
import { EmbeddingModelChoiceRequestSchema } from "./schema.js"

export * from "./schema.js"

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
