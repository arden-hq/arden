import { Schema } from "effect"
import { decoderFor } from "../common/boundary.js"
import { NonNegativeIntSchema } from "../common/schema.js"

const StorageBackfillSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  converted: NonNegativeIntSchema,
  remaining: NonNegativeIntSchema,
  finished: Schema.Boolean
})

export const StorageBackfillsSchema = Schema.Struct({
  backfills: Schema.Array(StorageBackfillSchema)
})

export type StorageBackfill = typeof StorageBackfillSchema.Type
export type StorageBackfills = typeof StorageBackfillsSchema.Type

export const decodeStorageBackfills = decoderFor(
  StorageBackfillsSchema,
  "Invalid storage backfills"
)
