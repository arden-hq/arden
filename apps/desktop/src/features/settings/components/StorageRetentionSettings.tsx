import { SettingsRows } from "@/components/layout/SettingsRows";
import { RETENTION, type RetentionPeriod, type StorageRetention } from "@arden-hq/protocol/storage";
import { useState } from "react";

import { getStorageRetentionApi, updateStorageRetentionApi } from "@/api/storage";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Slider } from "@/components/ui/Slider";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { useAutosave, AUTOSAVE_STATUS_KIND } from "@/features/settings/lib/useAutosave";
import {
  SettingsError,
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsSubRow
} from "./SettingsPage";
import { Stack, Section } from "@/components/layout/Layout";

const DEFAULT_DAYS = 30;

const daysOf = (period: RetentionPeriod): number | null =>
  period.kind === RETENTION.days ? period.days : null;

const keptFor = (days: number | null): RetentionPeriod =>
  days === null ? { kind: RETENTION.forever } : { kind: RETENTION.days, days };

const trimsMore = (next: RetentionPeriod, previous: RetentionPeriod): boolean => {
  const nextDays = daysOf(next);
  const previousDays = daysOf(previous);
  return nextDays !== null && (previousDays === null || nextDays < previousDays);
};

export function StorageRetentionSettings(): React.JSX.Element {
  const retention = useAutosave<StorageRetention>({
    load: getStorageRetentionApi,
    save: (patch, stored) => updateStorageRetentionApi({ ...stored, ...patch })
  });
  const [pending, setPending] = useState<Partial<StorageRetention> | null>(null);

  const draft = retention.draft;
  const view: StorageRetention | null = draft === null ? null : { ...draft, ...pending };

  const edit = (patch: Partial<StorageRetention>) => {
    if (draft === null) return;
    const trims = (Object.keys(patch) as Array<keyof StorageRetention>).some((key) =>
      trimsMore(patch[key] ?? draft[key], draft[key])
    );
    if (trims) {
      setPending({ ...pending, ...patch });
      return;
    }
    const rest =
      pending === null
        ? null
        : (Object.fromEntries(
            Object.entries(pending).filter(([key]) => !(key in patch))
          ) as Partial<StorageRetention>);
    setPending(rest !== null && Object.keys(rest).length > 0 ? rest : null);
    retention.edit(patch);
  };

  const apply = () => {
    if (pending === null) return;
    retention.edit(pending);
    setPending(null);
  };

  const enabled =
    view !== null && (daysOf(view.agentTrace) !== null || daysOf(view.wikiHistory) !== null);

  if (retention.status.kind === AUTOSAVE_STATUS_KIND.unavailable) {
    return (
      <Section label="Automatic tidying">
        <SettingsError
          title="Couldn’t load automatic tidying"
          message={retention.status.error}
          onRetry={retention.reload}
        />
      </Section>
    );
  }

  return (
    <Section label="Automatic tidying" meta={view === null ? undefined : onOff(enabled)}>
      <Stack gap="md">
        <SettingsRows>
          <SettingsSettingRow
            title="Trim finished agent logs"
            detail="Runs every hour"
            control={
              view === null ? (
                <SettingsSkeleton width={32} />
              ) : (
                <SwitchControl
                  checked={daysOf(view.agentTrace) !== null}
                  aria-label="Trim finished agent logs"
                  onChange={(on) => edit({ agentTrace: keptFor(on ? DEFAULT_DAYS : null) })}
                />
              )
            }
          />
          {view !== null && daysOf(view.agentTrace) !== null && (
            <SettingsSubRow
              title="Keep logs for"
              control={
                <Slider
                  label="Keep logs for"
                  value={daysOf(view.agentTrace) ?? DEFAULT_DAYS}
                  min={1}
                  max={365}
                  unit={{ spelled: "days", one: "day" }}
                  onChange={(days) => edit({ agentTrace: keptFor(days) })}
                />
              }
            />
          )}
          <SettingsSettingRow
            title="Clean old wiki history"
            detail="Runs every week"
            control={
              view === null ? (
                <SettingsSkeleton width={32} />
              ) : (
                <SwitchControl
                  checked={daysOf(view.wikiHistory) !== null}
                  aria-label="Clean old wiki history"
                  onChange={(on) => edit({ wikiHistory: keptFor(on ? DEFAULT_DAYS : null) })}
                />
              )
            }
          />
          {view !== null && daysOf(view.wikiHistory) !== null && (
            <SettingsSubRow
              title="Keep history for"
              control={
                <Slider
                  label="Keep history for"
                  value={daysOf(view.wikiHistory) ?? DEFAULT_DAYS}
                  min={1}
                  max={730}
                  unit={{ spelled: "days", one: "day" }}
                  onChange={(days) => edit({ wikiHistory: keptFor(days) })}
                />
              }
            />
          )}
          {pending !== null && (
            <SettingsSettingRow
              title="Apply to existing data"
              control={
                <>
                  <Button
                    variant="quiet"
                    disabled={retention.busy}
                    onClick={() => setPending(null)}
                  >
                    Discard
                  </Button>
                  <ConfirmAction
                    label="Apply tidying"
                    description="Trims existing data older than this now. It can’t be brought back."
                    confirmLabel="Apply"
                    triggerVariant="secondary"
                    triggerSize="md"
                    disabled={retention.busy}
                    onConfirm={apply}
                  >
                    Apply
                  </ConfirmAction>
                </>
              }
            />
          )}
        </SettingsRows>
        {retention.saveError && (
          <SettingsError
            title="Couldn’t update automatic tidying"
            message={retention.saveError}
            onRetry={retention.retry}
          />
        )}
      </Stack>
    </Section>
  );
}

function onOff(enabled: boolean): "On" | "Off" {
  return enabled ? "On" : "Off";
}
