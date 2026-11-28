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
  apiJson<StorageOverviewWire>(storageRoutes.overview);

export const getStorageSettingsApi = (): Promise<StorageSettingsWire> =>
  apiJson<StorageSettingsWire>(storageRoutes.settings);

export const updateStorageSettingsApi = (
  patch: StorageSettingsWire
): Promise<StorageOverviewWire> =>
  apiJson<StorageOverviewWire>(storageRoutes.settings, {
    method: "PATCH",
    body: storageRequests.updateSettings(patch)
  });

export const previewStorageCleanupApi = (
  context: StorageCleanupContextWire
): Promise<StorageCleanupPlanWire> =>
  apiJson<StorageCleanupPlanWire>(storageRoutes.cleanupPreview, {
    method: "POST",
    body: storageRequests.preview(context)
  });

export const executeStorageCleanupApi = (
  plan: StorageCleanupPlanWire,
  context: StorageCleanupContextWire
): Promise<StorageCleanupRunWire> =>
  apiJson<StorageCleanupRunWire>(storageRoutes.cleanup, {
    method: "POST",
    body: storageRequests.execute({ plan_id: plan.plan_id, ...context })
  });

export const tidyStorageApi = (): Promise<StorageOverviewWire> =>
  apiJson<StorageOverviewWire>(storageRoutes.tidy, { method: "POST" });

export const getStorageFilesApi = (): Promise<StorageFiles> =>
  apiJson<StorageFiles>(storageRoutes.files);

export const getStorageRetentionApi = (): Promise<StorageRetentionWire> =>
  apiJson<StorageRetentionWire>(storageRoutes.retention);

export const updateStorageRetentionApi = (
  settings: StorageRetentionWire
): Promise<StorageRetentionWire> =>
  apiJson<StorageRetentionWire>(storageRoutes.retention, {
    method: "PUT",
    body: storageRequests.updateRetention(settings)
  });

export const getStorageBackfillsApi = (): Promise<StorageBackfills> =>
  apiJson<StorageBackfills>(storageRoutes.backfills);
