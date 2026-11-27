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
import { storageRequests, storageRoutes } from "@arden-hq/protocol/storage";

import { apiJson } from "@/api/core";

export const getStorageOverviewApi = (): Promise<StorageOverviewWire> =>
  apiJson(storageRoutes.overview);

export const getStorageSettingsApi = (): Promise<StorageSettingsWire> =>
  apiJson(storageRoutes.settings);

export const updateStorageSettingsApi = (
  patch: StorageSettingsWire
): Promise<StorageOverviewWire> =>
  apiJson(storageRoutes.settings, {
    method: "PATCH",
    body: storageRequests.updateSettings(patch)
  });

export const previewStorageCleanupApi = (
  context: StorageCleanupContextWire
): Promise<StorageCleanupPlanWire> =>
  apiJson(storageRoutes.cleanupPreview, {
    method: "POST",
    body: storageRequests.preview(context)
  });

export const executeStorageCleanupApi = (
  plan: StorageCleanupPlanWire,
  context: StorageCleanupContextWire
): Promise<StorageCleanupRunWire> =>
  apiJson(storageRoutes.cleanup, {
    method: "POST",
    body: storageRequests.execute({ plan_id: plan.plan_id, ...context })
  });

export const tidyStorageApi = (): Promise<StorageOverviewWire> =>
  apiJson(storageRoutes.tidy, { method: "POST" });

export const getStorageFilesApi = (): Promise<StorageFiles> => apiJson(storageRoutes.files);

export const getStorageRetentionApi = (): Promise<StorageRetentionWire> =>
  apiJson(storageRoutes.retention);

export const updateStorageRetentionApi = (
  settings: StorageRetentionWire
): Promise<StorageRetentionWire> =>
  apiJson(storageRoutes.retention, {
    method: "PUT",
    body: storageRequests.updateRetention(settings)
  });

export const getStorageBackfillsApi = (): Promise<StorageBackfills> =>
  apiJson(storageRoutes.backfills);
