import { Schema } from "effect"

export const StorageBackfillsSchema = Schema.Struct({
  backfills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      converted: Schema.Number,
      remaining: Schema.Number,
      finished: Schema.Boolean
    })
  )
})

export type StorageBackfills = typeof StorageBackfillsSchema.Type
export type StorageBackfill = StorageBackfills["backfills"][number]
