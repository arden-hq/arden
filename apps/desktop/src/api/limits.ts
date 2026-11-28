import { runRoutes, type PlanLimitsReport } from "@arden-hq/protocol/runs";
import {
  limitSettingsRequests,
  limitSettingsRoutes,
  type LimitSettingsPatch,
  type LimitSettingsWire
} from "@arden-hq/protocol/settings";

import { apiJson } from "@/api/core";

export const getPlanLimitsApi = (): Promise<PlanLimitsReport> =>
  apiJson<PlanLimitsReport>(runRoutes.planLimits);

export const getLimitSettingsApi = (): Promise<LimitSettingsWire> =>
  apiJson<LimitSettingsWire>(limitSettingsRoutes.settings);

export const updateLimitSettingsApi = (patch: LimitSettingsPatch): Promise<LimitSettingsWire> =>
  apiJson<LimitSettingsWire>(limitSettingsRoutes.settings, {
    method: "PATCH",
    body: limitSettingsRequests.update(patch)
  });
