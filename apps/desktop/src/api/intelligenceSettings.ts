import {
  intelligenceSettingsDecoders,
  intelligenceSettingsRequests,
  intelligenceSettingsRoutes,
  type IntelligenceSettings,
  type IntelligenceSettingsPatch
} from "@arden-hq/protocol/settings";

import { apiDecoded } from "@/api/core";

export const getIntelligenceSettingsApi = (): Promise<IntelligenceSettings> =>
  apiDecoded(intelligenceSettingsRoutes.settings, intelligenceSettingsDecoders.settings);

export const updateIntelligenceSettingsApi = (
  patch: IntelligenceSettingsPatch
): Promise<IntelligenceSettings> =>
  apiDecoded(intelligenceSettingsRoutes.settings, intelligenceSettingsDecoders.settings, {
    method: "PATCH",
    body: intelligenceSettingsRequests.update(patch)
  });
