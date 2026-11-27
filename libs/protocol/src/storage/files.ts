import { Schema } from "effect"
import { decoderFor } from "../common/boundary.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "../common/schema.js"

export const STORAGE_FILE_KIND = { file: "file", directory: "directory" } as const

const StorageFileIdSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))

const StorageFileSchema = Schema.Struct({
  id: StorageFileIdSchema,
  name: Schema.NonEmptyString,
  path: Schema.NonEmptyString,
  sizeBytes: NonNegativeIntSchema,
  memberCount: PositiveIntSchema,
  kind: Schema.Literals(Object.values(STORAGE_FILE_KIND)),
  management: Schema.Struct({ action: Schema.Literal("inspect"), reason: Schema.NonEmptyString })
})

export const StorageFilesSchema = Schema.Struct({
  rootPath: Schema.NonEmptyString,
  files: Schema.Array(StorageFileSchema)
})

export type StorageFile = typeof StorageFileSchema.Type
export type StorageFiles = typeof StorageFilesSchema.Type

export const decodeStorageFiles = decoderFor(StorageFilesSchema, "Invalid storage files")
