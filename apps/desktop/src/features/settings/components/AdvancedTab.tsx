import {
  DEFAULT_INTELLIGENCE_SETTINGS,
  type IntelligenceSettingsWire
} from "@arden-hq/protocol/settings";
import { restoreModelScope } from "@/actions/server";
import {
  getIntelligenceSettingsApi,
  updateIntelligenceSettingsApi
} from "@/api/intelligenceSettings";
import { Section } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { ModelDefaults } from "@/features/settings/components/ModelsTab";
import { ModelSourceSections } from "@/features/settings/components/models/SearchModelSection";
import {
  RestoreDefaults,
  SettingsError,
  SettingsPageAction,
  SettingsSliderRow
} from "@/features/settings/components/SettingsPage";
import { useAutosave } from "@/features/settings/lib/useAutosave";
import { serverConfigRemote } from "@/stores/server-lists";

const ADVANCED_KEYS = [
  "max_agent_depth",
  "max_concurrent_agents",
  "max_concurrent_workers",
  "compaction_threshold",
  "compaction_keep_ratio",
  "summary_max_tokens"
] as const;
const DEFAULT_ADVANCED_WIRE: IntelligenceSettingsWire = {
  assistant_name: DEFAULT_INTELLIGENCE_SETTINGS.assistantName,
  max_agent_depth: DEFAULT_INTELLIGENCE_SETTINGS.maxAgentDepth,
  max_concurrent_agents: DEFAULT_INTELLIGENCE_SETTINGS.maxConcurrentAgents,
  max_concurrent_workers: DEFAULT_INTELLIGENCE_SETTINGS.maxConcurrentWorkers,
  compaction_threshold: DEFAULT_INTELLIGENCE_SETTINGS.compactionThreshold,
  compaction_keep_ratio: DEFAULT_INTELLIGENCE_SETTINGS.compactionKeepRatio,
  summary_max_tokens: DEFAULT_INTELLIGENCE_SETTINGS.summaryMaxTokens
};
const SUB_AGENT_STOPS = ["Off", "One level", "Two levels"] as const;
const toPercent = (fraction: number): number => Math.round(fraction * 100);

export function AdvancedTab(): React.JSX.Element {
  const { value: config } = serverConfigRemote.useEntry();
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
            also={
              config
                ? {
                    atDefaults: config.models.atDefaults.roles,
                    restore: () => restoreModelScope("roles", config.models)
                  }
                : undefined
            }
          />
        </SettingsPageAction>
      )}
      <Section label="Sub-agents">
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
      <Section label="Background work">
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
      <Section label="Summarizing long chats">
        <SettingsRows>
          <SettingsSliderRow
            title="Summarize when context is full"
            value={draft === null ? null : toPercent(draft.compaction_threshold)}
            min={10}
            max={100}
            step={5}
            unit="percent"
            onChange={(percent) => settings.edit({ compaction_threshold: percent / 100 })}
          />
          <SettingsSliderRow
            title="Keep newest messages as written"
            value={draft === null ? null : toPercent(draft.compaction_keep_ratio)}
            min={5}
            max={100}
            step={5}
            unit="percent"
            onChange={(percent) => settings.edit({ compaction_keep_ratio: percent / 100 })}
          />
          <SettingsSliderRow
            title="Summary length"
            value={draft?.summary_max_tokens ?? null}
            min={256}
            max={8_000}
            step={128}
            unit={{ spelled: "tokens", one: "token" }}
            onChange={(summary_max_tokens) => settings.edit({ summary_max_tokens })}
          />
        </SettingsRows>
      </Section>
      <ModelDefaults only="background-helper" />
      <ModelSourceSections />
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
