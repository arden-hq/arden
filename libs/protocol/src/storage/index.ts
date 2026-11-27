import { projectedDecoderFor, routeFor, runBoundary } from "../common/boundary.js"
import { ProtocolError } from "../common/errors.js"
import { decodeStorageBackfills } from "./backfills.js"
import { decodeStorageFiles } from "./files.js"
import { decodeStorageRetention, encodeStorageRetention } from "./retention.js"
import {
  StorageCleanupContextInputSchema,
  StorageCleanupPlanResponseSchema,
  StorageCleanupRunInputSchema,
  StorageOverviewResponseSchema,
  StorageSettingsPatchInputSchema,
  StorageSettingsResponseSchema,
  currentSessionToWire,
  decodeStorageCleanupRunForPlanEffect,
  getStoragePlanId,
  mapOverview,
  mapPlan,
  mapSettings,
  type PreparedStorageCleanupPreview,
  type PreparedStorageCleanupRequest,
  type StorageCleanupContext,
  type StorageCleanupPlan
} from "./schema.js"

export * from "./schema.js"
export * from "./retention.js"
export * from "./files.js"
export * from "./backfills.js"

const decodeCleanupPlan = projectedDecoderFor(
  StorageCleanupPlanResponseSchema,
  mapPlan,
  "Invalid Storage cleanup preview"
)
const encodeCleanupContext = routeFor(
  StorageCleanupContextInputSchema,
  (context) =>
    JSON.stringify({
      current_session: currentSessionToWire(context.currentSession),
      pinned_session_ids: context.pinnedSessionIds
    }),
  "Invalid Storage cleanup context"
)
const encodeCleanupRun = routeFor(
  StorageCleanupRunInputSchema,
  ({ planId, context }) =>
    JSON.stringify({
      plan_id: planId,
      current_session: currentSessionToWire(context.currentSession),
      pinned_session_ids: context.pinnedSessionIds
    }),
  "Invalid Storage cleanup request"
)

export const storageDecoders = {
  backfills: decodeStorageBackfills,
  files: decodeStorageFiles,
  retention: decodeStorageRetention,
  overview: projectedDecoderFor(
    StorageOverviewResponseSchema,
    mapOverview,
    "Invalid Storage overview"
  ),
  settings: projectedDecoderFor(
    StorageSettingsResponseSchema,
    mapSettings,
    "Invalid Storage settings"
  )
} as const

export const storageRequests = {
  updateRetention: encodeStorageRetention,
  preview: (context: StorageCleanupContext): PreparedStorageCleanupPreview => ({
    body: encodeCleanupContext(context),
    decode: decodeCleanupPlan
  }),
  execute: (
    plan: StorageCleanupPlan,
    context: StorageCleanupContext
  ): PreparedStorageCleanupRequest => {
    const planId = getStoragePlanId(plan)
    if (planId === undefined) {
      throw new ProtocolError(
        "Storage cleanup plans must come from storageRequests.preview().decode",
        { kind: "encode" }
      )
    }
    return {
      body: encodeCleanupRun({ planId, context }),
      decode: (value: unknown) =>
        runBoundary(
          decodeStorageCleanupRunForPlanEffect(value, planId, plan.actions.length),
          "Invalid Storage cleanup result",
          "decode"
        )
    }
  },
  updateSettings: routeFor(
    StorageSettingsPatchInputSchema,
    (settings) =>
      JSON.stringify({
        max_space: settings.maxSpace,
        allow_archived_session_deletion: settings.allowArchivedSessionDeletion,
        allow_inactive_session_deletion: settings.allowInactiveSessionDeletion,
        inactive_session_days: settings.inactiveSessionDays,
        minimum_current_sessions: settings.minimumCurrentSessions
      }),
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
