import {
  intelligenceSettingsDecoders,
  intelligenceSettingsRequests,
  intelligenceSettingsRoutes,
  INTELLIGENCE_SETTINGS_CHANGE,
  type IntelligenceSettings,
  type IntelligenceSettingsChange,
  type IntelligenceSettingsPatch
} from "@arden-hq/protocol/settings";

import { apiDecoded } from "@/api/core";

export const getIntelligenceSettingsApi = (): Promise<IntelligenceSettings> =>
  apiDecoded(intelligenceSettingsRoutes.settings, intelligenceSettingsDecoders.settings);

function intelligenceSettingsPatch(
  edited: Partial<IntelligenceSettings>
): IntelligenceSettingsPatch {
  const changes: IntelligenceSettingsChange[] = [];
  if (edited.assistantName !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.assistantName,
      value: edited.assistantName
    });
  if (edited.maxAgentDepth !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.maxAgentDepth,
      value: edited.maxAgentDepth
    });
  if (edited.maxConcurrentAgents !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentAgents,
      value: edited.maxConcurrentAgents
    });
  if (edited.maxConcurrentWorkers !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentWorkers,
      value: edited.maxConcurrentWorkers
    });
  if (edited.compactionThreshold !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.compactionThreshold,
      value: edited.compactionThreshold
    });
  if (edited.compactionKeepRatio !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.compactionKeepRatio,
      value: edited.compactionKeepRatio
    });
  if (edited.summaryMaxTokens !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.summaryMaxTokens,
      value: edited.summaryMaxTokens
    });
  return changes;
}

export const updateIntelligenceSettingsApi = (
  edited: Partial<IntelligenceSettings>
): Promise<IntelligenceSettings> =>
  apiDecoded(intelligenceSettingsRoutes.settings, intelligenceSettingsDecoders.settings, {
    method: "PATCH",
    body: intelligenceSettingsRequests.update(intelligenceSettingsPatch(edited))
  });
