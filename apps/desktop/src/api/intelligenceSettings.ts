import {
  intelligenceSettingsDecoders,
  intelligenceSettingsRequests,
  intelligenceSettingsRoutes,
  INTELLIGENCE_SETTINGS_CHANGE,
  type IntelligenceSettingsChange,
  type IntelligenceSettingsPatch,
  type IntelligenceSettingsWire
} from "@arden-hq/protocol/settings";

import { apiDecoded } from "@/api/core";

export const getIntelligenceSettingsApi = (): Promise<IntelligenceSettingsWire> =>
  apiDecoded(intelligenceSettingsRoutes.settings, intelligenceSettingsDecoders.settings);

function intelligenceSettingsPatch(
  edited: Partial<IntelligenceSettingsWire>
): IntelligenceSettingsPatch {
  const changes: IntelligenceSettingsChange[] = [];
  if (edited.assistant_name !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.assistantName,
      value: edited.assistant_name
    });
  if (edited.max_agent_depth !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.maxAgentDepth,
      value: edited.max_agent_depth
    });
  if (edited.max_concurrent_agents !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentAgents,
      value: edited.max_concurrent_agents
    });
  if (edited.max_concurrent_workers !== undefined)
    changes.push({
      kind: INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentWorkers,
      value: edited.max_concurrent_workers
    });
  return changes;
}

export const updateIntelligenceSettingsApi = (
  edited: Partial<IntelligenceSettingsWire>
): Promise<IntelligenceSettingsWire> =>
  apiDecoded(intelligenceSettingsRoutes.settings, intelligenceSettingsDecoders.settings, {
    method: "PATCH",
    body: intelligenceSettingsRequests.update(intelligenceSettingsPatch(edited))
  });
