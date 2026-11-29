import type {
  StorageBackfills,
  StorageCleanupContextWire,
  StorageCleanupPlanWire,
  StorageCleanupRunWire,
  StorageFiles,
  StorageOverviewWire,
  StorageRetentionWire,
  StorageSettingsWire
} from "@arden-hq/protocol/storage";
import { storageDecoders, storageRequests, storageRoutes } from "@arden-hq/protocol/storage";

import { apiDecoded } from "@/api/core";

export const getStorageOverviewApi = (): Promise<StorageOverviewWire> =>
  apiDecoded(storageRoutes.overview, storageDecoders.overview);

export const getStorageSettingsApi = (): Promise<StorageSettingsWire> =>
  apiDecoded(storageRoutes.settings, storageDecoders.settings);

export const updateStorageSettingsApi = (
  patch: StorageSettingsWire
): Promise<StorageOverviewWire> =>
  apiDecoded(storageRoutes.settings, storageDecoders.overview, {
    method: "PATCH",
    body: storageRequests.updateSettings(patch)
  });

export const previewStorageCleanupApi = (
  context: StorageCleanupContextWire
): Promise<StorageCleanupPlanWire> =>
  apiDecoded(storageRoutes.cleanupPreview, storageDecoders.cleanupPlan, {
    method: "POST",
    body: storageRequests.preview(context)
  });

export const executeStorageCleanupApi = (
  plan: StorageCleanupPlanWire,
  context: StorageCleanupContextWire
): Promise<StorageCleanupRunWire> =>
  apiDecoded(storageRoutes.cleanup, storageDecoders.cleanupRun, {
    method: "POST",
    body: storageRequests.execute({ plan_id: plan.plan_id, ...context })
  });

export const tidyStorageApi = (): Promise<StorageOverviewWire> =>
  apiDecoded(storageRoutes.tidy, storageDecoders.overview, { method: "POST" });

export const getStorageFilesApi = (): Promise<StorageFiles> =>
  apiDecoded(storageRoutes.files, storageDecoders.files);

export const getStorageRetentionApi = (): Promise<StorageRetentionWire> =>
  apiDecoded(storageRoutes.retention, storageDecoders.retention);

export const updateStorageRetentionApi = (
  settings: StorageRetentionWire
): Promise<StorageRetentionWire> =>
  apiDecoded(storageRoutes.retention, storageDecoders.retention, {
    method: "PUT",
    body: storageRequests.updateRetention(settings)
  });

export const getStorageBackfillsApi = (): Promise<StorageBackfills> =>
  apiDecoded(storageRoutes.backfills, storageDecoders.backfills);
