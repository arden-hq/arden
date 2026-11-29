import { decoderFor, strictEncoderFor } from "../common/boundary.js"
import { StorageBackfillsSchema } from "./backfills.js"
import { StorageFilesSchema } from "./files.js"
import { StorageRetentionSchema } from "./retention.js"
import {
  StorageCleanupContextRequestSchema,
  StorageCleanupPlanSchema,
  StorageCleanupRequestSchema,
  StorageCleanupRunSchema,
  StorageOverviewSchema,
  StorageSettingsPatchRequestSchema,
  StorageSettingsSchema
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

export const storageDecoders = {
  overview: decoderFor(StorageOverviewSchema, "Invalid Storage overview"),
  settings: decoderFor(StorageSettingsSchema, "Invalid Storage settings"),
  cleanupPlan: decoderFor(StorageCleanupPlanSchema, "Invalid Storage cleanup plan"),
  cleanupRun: decoderFor(StorageCleanupRunSchema, "Invalid Storage cleanup result"),
  files: decoderFor(StorageFilesSchema, "Invalid Storage files"),
  retention: decoderFor(StorageRetentionSchema, "Invalid Storage retention"),
  backfills: decoderFor(StorageBackfillsSchema, "Invalid Storage backfills")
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
