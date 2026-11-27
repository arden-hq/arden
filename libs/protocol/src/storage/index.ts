import { strictEncoderFor } from "../common/boundary.js"
import { StorageRetentionSchema } from "./retention.js"
import {
  StorageCleanupContextRequestSchema,
  StorageCleanupRequestSchema,
  StorageSettingsPatchRequestSchema
} from "./schema.js"

export * from "./schema.js"
export * from "./retention.js"
export * from "./files.js"
export * from "./backfills.js"

export const storageRequests = {
  updateRetention: strictEncoderFor(StorageRetentionSchema, "Invalid retention settings"),
  preview: strictEncoderFor(StorageCleanupContextRequestSchema, "Invalid Storage cleanup context"),
  execute: strictEncoderFor(StorageCleanupRequestSchema, "Invalid Storage cleanup request"),
  updateSettings: strictEncoderFor(
    StorageSettingsPatchRequestSchema,
    "Invalid Storage settings patch"
  )
} as const

export const storageRoutes = Object.freeze({
  backfills: "/storage/backfills",
  files: "/storage/files",
  retention: "/storage/retention",
  overview: "/storage",
  settings: "/storage/settings",
  cleanupPreview: "/storage/cleanup/preview",
  cleanup: "/storage/cleanup",
  tidy: "/storage/tidy"
})
