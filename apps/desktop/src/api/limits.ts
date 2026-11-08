import { runDecoders, runRoutes, type PlanLimitsReport } from "@arden-hq/protocol/runs";
import {
  limitSettingsDecoders,
  limitSettingsRequests,
  limitSettingsRoutes,
  type LimitSettings,
  type LimitSettingsPatch
} from "@arden-hq/protocol/settings";

import { apiDecoded } from "@/api/core";

export const getPlanLimitsApi = (): Promise<PlanLimitsReport> =>
  apiDecoded(runRoutes.planLimits, runDecoders.planLimits);

export const getLimitSettingsApi = (): Promise<LimitSettings> =>
  apiDecoded(limitSettingsRoutes.settings, limitSettingsDecoders.settings);

export const updateLimitSettingsApi = (patch: LimitSettingsPatch): Promise<LimitSettings> =>
  apiDecoded(limitSettingsRoutes.settings, limitSettingsDecoders.settings, {
    method: "PATCH",
    body: limitSettingsRequests.update(patch)
  });
