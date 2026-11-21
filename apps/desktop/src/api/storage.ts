import type { StorageBackfills, StorageFiles, StorageRetention } from "@arden-hq/protocol/storage";
import {
  storageDecoders,
  storageRequests,
  storageRoutes,
  type StorageCleanupContext,
  type StorageCleanupPlan,
  type StorageCleanupRun,
  type StorageOverview,
  type StorageSettings,
  type StorageSettingsPatch
} from "@arden-hq/protocol/storage";

import { apiDecoded } from "@/api/core";

export const getStorageOverviewApi = (): Promise<StorageOverview> =>
  apiDecoded(storageRoutes.overview, storageDecoders.overview);

export const getStorageSettingsApi = (): Promise<StorageSettings> =>
  apiDecoded(storageRoutes.settings, storageDecoders.settings);

export const updateStorageSettingsApi = (patch: StorageSettingsPatch): Promise<StorageOverview> =>
  apiDecoded(storageRoutes.settings, storageDecoders.overview, {
    method: "PATCH",
    body: storageRequests.updateSettings(patch)
  });

export const previewStorageCleanupApi = (
  context: StorageCleanupContext
): Promise<StorageCleanupPlan> => {
  const request = storageRequests.preview(context);
  return apiDecoded(storageRoutes.cleanupPreview, request.decode, {
    method: "POST",
    body: request.body
  });
};

export const executeStorageCleanupApi = (
  plan: StorageCleanupPlan,
  context: StorageCleanupContext
): Promise<StorageCleanupRun> => {
  const request = storageRequests.execute(plan, context);
  return apiDecoded(storageRoutes.cleanup, request.decode, { method: "POST", body: request.body });
};

export const tidyStorageApi = (): Promise<StorageOverview> =>
  apiDecoded(storageRoutes.tidy, storageDecoders.overview, { method: "POST" });

export const getStorageFilesApi = (): Promise<StorageFiles> =>
  apiDecoded(storageRoutes.files, storageDecoders.files);

export const getStorageRetentionApi = (): Promise<StorageRetention> =>
  apiDecoded(storageRoutes.retention, storageDecoders.retention);

export const updateStorageRetentionApi = (settings: StorageRetention): Promise<StorageRetention> =>
  apiDecoded(storageRoutes.retention, storageDecoders.retention, {
    method: "PUT",
    body: storageRequests.updateRetention(settings)
  });

export const getStorageBackfillsApi = (): Promise<StorageBackfills> =>
  apiDecoded(storageRoutes.backfills, storageDecoders.backfills);
