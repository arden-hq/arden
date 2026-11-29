import { decoderFor } from "../common/boundary.js"
import { ContextCompactionResponseSchema } from "./schema.js"

export { CONTEXT_COMPACTION_STATUS, type ContextCompactionResponse } from "./schema.js"

export const contextDecoders = {
  compact: decoderFor(ContextCompactionResponseSchema, "Invalid compaction result")
} as const

export const contextRoutes = {
  compact: "/compact"
}
