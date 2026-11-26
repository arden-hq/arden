import { SettingsRows } from "@/components/layout/SettingsRows";
import {
  DEFAULT_INTELLIGENCE_SETTINGS,
  type IntelligenceSettings
} from "@arden-hq/protocol/settings";

import {
  getIntelligenceSettingsApi,
  updateIntelligenceSettingsApi
} from "@/api/intelligenceSettings";
import { Slider, SliderSkeleton } from "@/components/ui/Slider";
import { RestoreDefaults } from "@/features/settings/components/RestoreDefaults";
import { ModelDefaults } from "@/features/settings/components/ModelsTab";
import { ModelSourceSections } from "@/features/settings/components/models/ModelSourceSections";
import { Section } from "@/components/layout/Layout";
import {
  SettingsError,
  SettingsPageAction,
  SettingsSettingRow
} from "@/features/settings/components/SettingsPage";
import { restoreModelScope } from "@/actions/server";
import { serverConfigRemote } from "@/stores/server-lists";
import { useAutosave, AUTOSAVE_STATUS_KIND } from "@/features/settings/lib/useAutosave";
import { SLIDER_UNIT } from "@/components/ui/sliderGeometry";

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
  if (settings.status.kind === AUTOSAVE_STATUS_KIND.unavailable) {
    return (
      <SettingsError
        title="Couldn’t load advanced settings"
        message={settings.status.error}
        onRetry={settings.reload}
      />
    );
  }
  const draft = settings.draft;
  const levels = draft === null ? null : Math.min(2, Math.max(0, draft.maxAgentDepth - 1));
  const loading = <SliderSkeleton />;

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
          <SettingsSettingRow
            title="Depth"
            control={
              levels === null ? (
                <SliderSkeleton />
              ) : (
                <Slider
                  label="Sub-agents"
                  value={levels}
                  stops={SUB_AGENT_STOPS}
                  onChange={(next) => settings.edit({ maxAgentDepth: next + 1 })}
                />
              )
            }
          />
          <SettingsSettingRow
            title="Per chat"
            control={
              draft === null ? (
                <SliderSkeleton />
              ) : (
                <Slider
                  label="Sub-agents per chat"
                  value={draft.maxConcurrentAgents}
                  min={1}
                  max={10}
                  unit={SLIDER_UNIT.count}
                  onChange={(maxConcurrentAgents) => settings.edit({ maxConcurrentAgents })}
                />
              )
            }
          />
        </SettingsRows>
      </Section>
      <Section label="Background work">
        <SettingsRows>
          <SettingsSettingRow
            title="Background jobs at once"
            control={
              draft === null ? (
                <SliderSkeleton />
              ) : (
                <Slider
                  label="Background jobs at once"
                  value={draft.maxConcurrentWorkers}
                  min={1}
                  max={32}
                  unit={SLIDER_UNIT.count}
                  onChange={(maxConcurrentWorkers) => settings.edit({ maxConcurrentWorkers })}
                />
              )
            }
          />
        </SettingsRows>
      </Section>
      <Section label="Summarizing long chats">
        <SettingsRows>
          <SettingsSettingRow
            title="Summarize when context is full"
            control={
              draft === null ? (
                loading
              ) : (
                <Slider
                  label="Summarize when context is full"
                  value={toPercent(draft.compactionThreshold)}
                  min={10}
                  max={100}
                  step={5}
                  unit={SLIDER_UNIT.percent}
                  onChange={(percent) => settings.edit({ compactionThreshold: percent / 100 })}
                />
              )
            }
          />
          <SettingsSettingRow
            title="Keep newest messages as written"
            control={
              draft === null ? (
                loading
              ) : (
                <Slider
                  label="Keep newest messages as written"
                  value={toPercent(draft.compactionKeepRatio)}
                  min={5}
                  max={100}
                  step={5}
                  unit={SLIDER_UNIT.percent}
                  onChange={(percent) => settings.edit({ compactionKeepRatio: percent / 100 })}
                />
              )
            }
          />
          <SettingsSettingRow
            title="Summary length"
            control={
              draft === null ? (
                loading
              ) : (
                <Slider
                  label="Summary length"
                  value={draft.summaryMaxTokens}
                  min={256}
                  max={8_000}
                  step={128}
                  unit={{ spelled: "tokens", one: "token" }}
                  onChange={(summaryMaxTokens) => settings.edit({ summaryMaxTokens })}
                />
              )
            }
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
