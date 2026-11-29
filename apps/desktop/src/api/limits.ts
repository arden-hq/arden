import { runDecoders, runRoutes, type PlanLimitsReport } from "@arden-hq/protocol/runs";
import {
  limitSettingsDecoders,
  limitSettingsRequests,
  limitSettingsRoutes,
  type LimitSettingsPatch,
  type LimitSettingsWire
} from "@arden-hq/protocol/settings";

import { apiDecoded } from "@/api/core";

export const getPlanLimitsApi = (): Promise<PlanLimitsReport> =>
  apiDecoded(runRoutes.planLimits, runDecoders.planLimits);

export const getLimitSettingsApi = (): Promise<LimitSettingsWire> =>
  apiDecoded(limitSettingsRoutes.settings, limitSettingsDecoders.settings);

export const updateLimitSettingsApi = (patch: LimitSettingsPatch): Promise<LimitSettingsWire> =>
  apiDecoded(limitSettingsRoutes.settings, limitSettingsDecoders.settings, {
    method: "PATCH",
    body: limitSettingsRequests.update(patch)
  });
