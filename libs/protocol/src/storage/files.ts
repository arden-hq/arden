import { Schema } from "effect"

export const STORAGE_FILE_KIND = { file: "file", directory: "directory" } as const

export const StorageFilesSchema = Schema.Struct({
  rootPath: Schema.String,
  files: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      path: Schema.String,
      sizeBytes: Schema.Number,
      memberCount: Schema.Number,
      kind: Schema.Literals(Object.values(STORAGE_FILE_KIND)),
      management: Schema.Struct({ action: Schema.Literal("inspect"), reason: Schema.String })
    })
  )
})

export type StorageFiles = typeof StorageFilesSchema.Type
export type StorageFile = StorageFiles["files"][number]
export type StorageFileKind = StorageFile["kind"]
