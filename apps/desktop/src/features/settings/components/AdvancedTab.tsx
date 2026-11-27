import {
  DEFAULT_INTELLIGENCE_SETTINGS,
  type IntelligenceSettings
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
  "maxAgentDepth",
  "maxConcurrentAgents",
  "maxConcurrentWorkers",
  "compactionThreshold",
  "compactionKeepRatio",
  "summaryMaxTokens"
] as const;
const SUB_AGENT_STOPS = ["Off", "One level", "Two levels"] as const;
const toPercent = (fraction: number): number => Math.round(fraction * 100);

export function AdvancedTab(): React.JSX.Element {
  const { value: config } = serverConfigRemote.useEntry();
  const settings = useAutosave<IntelligenceSettings>({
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
            defaults={DEFAULT_INTELLIGENCE_SETTINGS}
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
            value={draft === null ? null : Math.min(2, Math.max(0, draft.maxAgentDepth - 1))}
            stops={SUB_AGENT_STOPS}
            onChange={(next) => settings.edit({ maxAgentDepth: next + 1 })}
          />
          <SettingsSliderRow
            title="Per chat"
            label="Sub-agents per chat"
            value={draft?.maxConcurrentAgents ?? null}
            min={1}
            max={10}
            unit="count"
            onChange={(maxConcurrentAgents) => settings.edit({ maxConcurrentAgents })}
          />
        </SettingsRows>
      </Section>
      <Section label="Background work">
        <SettingsRows>
          <SettingsSliderRow
            title="Background jobs at once"
            value={draft?.maxConcurrentWorkers ?? null}
            min={1}
            max={32}
            unit="count"
            onChange={(maxConcurrentWorkers) => settings.edit({ maxConcurrentWorkers })}
          />
        </SettingsRows>
      </Section>
      <Section label="Summarizing long chats">
        <SettingsRows>
          <SettingsSliderRow
            title="Summarize when context is full"
            value={draft === null ? null : toPercent(draft.compactionThreshold)}
            min={10}
            max={100}
            step={5}
            unit="percent"
            onChange={(percent) => settings.edit({ compactionThreshold: percent / 100 })}
          />
          <SettingsSliderRow
            title="Keep newest messages as written"
            value={draft === null ? null : toPercent(draft.compactionKeepRatio)}
            min={5}
            max={100}
            step={5}
            unit="percent"
            onChange={(percent) => settings.edit({ compactionKeepRatio: percent / 100 })}
          />
          <SettingsSliderRow
            title="Summary length"
            value={draft?.summaryMaxTokens ?? null}
            min={256}
            max={8_000}
            step={128}
            unit={{ spelled: "tokens", one: "token" }}
            onChange={(summaryMaxTokens) => settings.edit({ summaryMaxTokens })}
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
