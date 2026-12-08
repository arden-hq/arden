import {
  DEFAULT_INTELLIGENCE_SETTINGS,
  type IntelligenceSettingsWire
} from "@arden-hq/protocol/settings";
import {
  getIntelligenceSettingsApi,
  updateIntelligenceSettingsApi
} from "@/api/intelligenceSettings";
import { Section } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import {
  RestoreDefaults,
  SettingsError,
  SettingsPageAction,
  SettingsSliderRow
} from "@/features/settings/components/SettingsPage";
import { useAutosave } from "@/features/settings/lib/useAutosave";

const ADVANCED_KEYS = [
  "max_agent_depth",
  "max_concurrent_agents",
  "max_concurrent_workers"
] as const;
const DEFAULT_ADVANCED_WIRE: IntelligenceSettingsWire = {
  assistant_name: DEFAULT_INTELLIGENCE_SETTINGS.assistantName,
  max_agent_depth: DEFAULT_INTELLIGENCE_SETTINGS.maxAgentDepth,
  max_concurrent_agents: DEFAULT_INTELLIGENCE_SETTINGS.maxConcurrentAgents,
  max_concurrent_workers: DEFAULT_INTELLIGENCE_SETTINGS.maxConcurrentWorkers
};
const SUB_AGENT_STOPS = ["Off", "One level", "Two levels"] as const;

export function AdvancedTab(): React.JSX.Element {
  const settings = useAutosave<IntelligenceSettingsWire>({
    load: getIntelligenceSettingsApi,
    save: updateIntelligenceSettingsApi
  });

  if (settings.status.kind === "unavailable") {
    return (
      <SettingsError
        title="Couldn’t load advanced settings"
        message={settings.status.error}
        onRetry={settings.reload}
      />
    );
  }

  const draft = settings.draft;

  return (
    <>
      {draft !== null && (
        <SettingsPageAction>
          <RestoreDefaults
            current={draft}
            defaults={DEFAULT_ADVANCED_WIRE}
            keys={ADVANCED_KEYS}
            apply={settings.edit}
            status={{ busy: settings.busy, saved: settings.confirmed }}
            noun="Advanced"
          />
        </SettingsPageAction>
      )}
      <Section label="Sub-agents" anchor="advanced-subagents">
        <SettingsRows>
          <SettingsSliderRow
            title="Depth"
            label="Sub-agents"
            value={draft === null ? null : Math.min(2, Math.max(0, draft.max_agent_depth - 1))}
            stops={SUB_AGENT_STOPS}
            onChange={(next) => settings.edit({ max_agent_depth: next + 1 })}
          />
          <SettingsSliderRow
            title="Per chat"
            label="Sub-agents per chat"
            value={draft?.max_concurrent_agents ?? null}
            min={1}
            max={10}
            unit="count"
            onChange={(max_concurrent_agents) => settings.edit({ max_concurrent_agents })}
          />
        </SettingsRows>
      </Section>
      <Section label="Background work" anchor="advanced-background">
        <SettingsRows>
          <SettingsSliderRow
            title="Background jobs at once"
            value={draft?.max_concurrent_workers ?? null}
            min={1}
            max={32}
            unit="count"
            onChange={(max_concurrent_workers) => settings.edit({ max_concurrent_workers })}
          />
        </SettingsRows>
      </Section>
      {settings.saveError && (
        <SettingsError
          title="Couldn’t save advanced settings"
          message={settings.saveError}
          onRetry={settings.retry}
        />
      )}
    </>
  );
}
