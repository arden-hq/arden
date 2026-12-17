import { Section } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Swatches, type SwatchOption } from "@/components/ui/Swatches";
import {
  RestoreDefaults,
  SettingsPageAction,
  SettingsSegmentRow,
  SettingsSettingRow,
  SettingsSliderRow,
  SettingsSwitchRow
} from "@/features/settings/components/SettingsPage";
import { INTERFACE_SIZE_RANGE, useInterfaceZoom } from "@/hooks/useInterfaceZoom";
import { READING_TEXT_SIZES } from "@/hooks/useReadingTextSizeEffect";
import { READING_WIDTHS } from "@/hooks/useReadingWidthEffect";
import { ACCENT_PALETTES } from "@/lib/theme/palettes";
import { ASIDE_CHORD, ASIDE_CHORD_LABEL } from "@/stores/pref-types";
import {
  DEFAULT_PREFS,
  useStore,
  type LinkOpenBehavior,
  type NotificationLevel,
  type Prefs,
  type ReduceMotion,
  type ThemeChoice
} from "@/stores";

const ASIDE_CHORD_OPTIONS = Object.values(ASIDE_CHORD).map((value) => ({
  value,
  label: ASIDE_CHORD_LABEL[value]
}));

const APPEARANCE_KEYS = [
  "theme",
  "accent",
  "readingWidth",
  "readingTextSize",
  "reduceMotion",
  "linkOpenBehavior",
  "notificationLevel",
  "automaticUpdates"
] as const;
type AppearanceKey = (typeof APPEARANCE_KEYS)[number];

const THEMES: ReadonlyArray<{ value: ThemeChoice; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" }
];
const TEXT_SIZES = READING_TEXT_SIZES.map(({ id, label }) => ({ value: id, label }));
const MOTIONS: ReadonlyArray<{ value: ReduceMotion; label: string }> = [
  { value: "system", label: "System" },
  { value: "reduce", label: "Reduce" }
];
const NOTIFICATIONS: ReadonlyArray<{ value: NotificationLevel; label: string }> = [
  { value: "off", label: "Off" },
  { value: "needs_you", label: "Questions, approvals & events" },
  { value: "everything", label: "Everything" }
];
const LINK_OPENS: ReadonlyArray<{ value: LinkOpenBehavior; label: string }> = [
  { value: "system", label: "Your browser" },
  { value: "arden", label: "Arden" }
];
const ACCENT_SWATCHES: readonly SwatchOption<string>[] = ACCENT_PALETTES.map((p) => ({
  value: p.id,
  name: p.name,
  fill: p.light.accent
}));

export function AppearanceTab(): React.JSX.Element {
  const prefs = useStore((s) => s.prefs);
  const setPref = useStore((s) => s.setPref);
  const interfaceZoom = useInterfaceZoom();

  const applyAppearance = (next: Pick<Prefs, AppearanceKey>) => {
    for (const key of APPEARANCE_KEYS) setPref(key, next[key]);
  };

  return (
    <>
      <SettingsPageAction>
        <RestoreDefaults
          current={prefs}
          defaults={DEFAULT_PREFS}
          keys={APPEARANCE_KEYS}
          apply={applyAppearance}
          noun="Appearance"
        />
      </SettingsPageAction>

      <Section label="Look" anchor="appearance-theme">
        <SettingsRows>
          <SettingsSegmentRow
            title="Theme"
            value={prefs.theme}
            options={THEMES}
            onChange={(v) => setPref("theme", v)}
          />
          <SettingsSettingRow
            title="Accent color"
            control={
              <Swatches
                size="standard"
                label="Accent palette"
                value={prefs.accent}
                options={ACCENT_SWATCHES}
                onChange={(id) => setPref("accent", id)}
              />
            }
          />
          <SettingsSliderRow
            title="Page width"
            value={Math.max(
              0,
              READING_WIDTHS.findIndex((w) => w.id === prefs.readingWidth)
            )}
            stops={READING_WIDTHS.map((w) => w.label)}
            onChange={(i) => {
              const width = READING_WIDTHS[i];
              if (width !== undefined) setPref("readingWidth", width.id);
            }}
          />
          <SettingsSegmentRow
            title="Chat text size"
            value={prefs.readingTextSize}
            options={TEXT_SIZES}
            onChange={(v) => setPref("readingTextSize", v)}
          />
          <SettingsSegmentRow
            title="Motion"
            value={prefs.reduceMotion}
            options={MOTIONS}
            onChange={(v) => setPref("reduceMotion", v)}
          />
          <SettingsSwitchRow
            title="Trackpad haptics"
            checked={prefs.haptics}
            onChange={(next) => setPref("haptics", next)}
          />
          <SettingsSliderRow
            title="Interface size"
            value={interfaceZoom.percent}
            min={INTERFACE_SIZE_RANGE.min}
            max={INTERFACE_SIZE_RANGE.max}
            step={INTERFACE_SIZE_RANGE.step}
            unit="percent"
            onChange={interfaceZoom.setPercent}
          />
        </SettingsRows>
      </Section>

      <Section label="While Arden works" anchor="appearance-notifications">
        <SettingsRows>
          <SettingsSegmentRow
            title="Notifications"
            value={prefs.notificationLevel}
            options={NOTIFICATIONS}
            onChange={(v) => setPref("notificationLevel", v)}
          />
        </SettingsRows>
      </Section>

      <Section label="Links and shortcuts" anchor="appearance-links">
        <SettingsRows>
          <SettingsSegmentRow
            title="Open links in"
            value={prefs.linkOpenBehavior}
            options={LINK_OPENS}
            onChange={(v) => setPref("linkOpenBehavior", v)}
          />
          <SettingsSegmentRow
            title="Aside shortcut"
            value={prefs.asideChord}
            options={ASIDE_CHORD_OPTIONS}
            onChange={(next) => setPref("asideChord", next)}
          />
          <SettingsSwitchRow
            title="Hide Aside from screen capture"
            checked={prefs.asideHideFromCapture}
            onChange={(next) => setPref("asideHideFromCapture", next)}
          />
        </SettingsRows>
      </Section>

      <Section label="Updates" anchor="appearance-updates">
        <SettingsRows>
          <SettingsSwitchRow
            title="Automatic updates"
            checked={prefs.automaticUpdates}
            onChange={(next) => setPref("automaticUpdates", next)}
          />
        </SettingsRows>
      </Section>
    </>
  );
}
