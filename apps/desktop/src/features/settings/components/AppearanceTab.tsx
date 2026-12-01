import { useRef, useState } from "react";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { Kbd } from "@/components/ui/Kbd";
import { Swatches, type SwatchOption } from "@/components/ui/Swatches";
import {
  RestoreDefaults,
  SettingsPageAction,
  SettingsSegmented,
  SettingsSegmentRow,
  SettingsSettingRow,
  SettingsSliderRow,
  SettingsSwitchRow
} from "@/features/settings/components/SettingsPage";
import { INTERFACE_SIZE_RANGE, useInterfaceZoom } from "@/hooks/useInterfaceZoom";
import { useMutationState } from "@/hooks/useMutationState";
import { READING_TEXT_SIZES } from "@/hooks/useReadingTextSizeEffect";
import { READING_WIDTHS } from "@/hooks/useReadingWidthEffect";
import { handCaptureBridge, quickCaptureBridge } from "@/lib/desktop/bridge";
import { eventToAccelerator, formatAccelerator } from "@/lib/format/accelerator";
import { useSubscription } from "@/lib/react/useSubscription";
import { ACCENT_PALETTES } from "@/lib/theme/palettes";
import { ASIDE_CHORD, ASIDE_CHORD_LABEL } from "@/stores/pref-types";
import {
  DEFAULT_PREFS,
  HAND_CAPTURE_BOTH_COMMAND,
  useStore,
  type CornerProfile,
  type DictationEngine,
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
  "cornerProfile",
  "readingWidth",
  "readingTextSize",
  "reduceMotion",
  "linkOpenBehavior",
  "quickCaptureShortcut",
  "handCaptureShortcut",
  "notificationLevel",
  "dictationEngine",
  "automaticUpdates"
] as const;
type AppearanceKey = (typeof APPEARANCE_KEYS)[number];
type HandShortcutMode = "both" | "custom" | "off";

const THEMES: ReadonlyArray<{ value: ThemeChoice; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" }
];
const CORNER_PROFILES: ReadonlyArray<{ value: CornerProfile; label: string }> = [
  { value: "round", label: "Round" },
  { value: "square", label: "Soft square" }
];
const TEXT_SIZES = READING_TEXT_SIZES.map(({ id, label }) => ({ value: id, label }));
const MOTIONS: ReadonlyArray<{ value: ReduceMotion; label: string }> = [
  { value: "system", label: "System" },
  { value: "reduce", label: "Reduce" }
];
const NOTIFICATIONS: ReadonlyArray<{ value: NotificationLevel; label: string }> = [
  { value: "off", label: "Off" },
  { value: "needs_you", label: "Questions & approvals" },
  { value: "everything", label: "Everything" }
];
const DICTATIONS: ReadonlyArray<{ value: DictationEngine; label: string }> = [
  { value: "chatgpt", label: "ChatGPT" },
  { value: "mac", label: "On this Mac" }
];
const LINK_OPENS: ReadonlyArray<{ value: LinkOpenBehavior; label: string }> = [
  { value: "system", label: "Your browser" },
  { value: "arden", label: "Arden" }
];
const HAND_MODES: ReadonlyArray<{ value: HandShortcutMode; label: string }> = [
  { value: "both", label: "⇧ + both ⌘" },
  { value: "custom", label: "Custom" },
  { value: "off", label: "Off" }
];
const ACCENT_SWATCHES: readonly SwatchOption<string>[] = ACCENT_PALETTES.map((p) => ({
  value: p.id,
  name: p.name,
  fill: p.light.accent
}));

const bindQuickCapture = (accelerator: string) => quickCaptureBridge().setShortcut(accelerator);
const bindHandCapture = (shortcut: string): Promise<boolean> =>
  handCaptureBridge()?.setShortcut(shortcut) ?? Promise.resolve(false);

export function AppearanceTab(): React.JSX.Element {
  const prefs = useStore((s) => s.prefs);
  const setPref = useStore((s) => s.setPref);
  const interfaceZoom = useInterfaceZoom();

  const applyAppearance = async (next: Pick<Prefs, AppearanceKey>) => {
    const cur = useStore.getState().prefs;
    if (
      next.quickCaptureShortcut !== cur.quickCaptureShortcut &&
      !(await bindQuickCapture(next.quickCaptureShortcut))
    )
      throw new Error("The shortcut could not be registered.");
    if (
      next.handCaptureShortcut !== cur.handCaptureShortcut &&
      !(await bindHandCapture(next.handCaptureShortcut))
    )
      throw new Error("The shortcut could not be registered.");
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

      <Section label="Look">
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
          <SettingsSegmentRow
            title="Corner shape"
            value={prefs.cornerProfile}
            options={CORNER_PROFILES}
            onChange={(v) => setPref("cornerProfile", v)}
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

      <Section label="While Arden works">
        <SettingsRows>
          <SettingsSegmentRow
            title="Notifications"
            value={prefs.notificationLevel}
            options={NOTIFICATIONS}
            onChange={(v) => setPref("notificationLevel", v)}
          />
          <SettingsSegmentRow
            title="Dictation"
            value={prefs.dictationEngine}
            options={DICTATIONS}
            onChange={(v) => setPref("dictationEngine", v)}
          />
          <SettingsSwitchRow
            title="Show Arden in the notch"
            checked={prefs.showInNotch}
            onChange={(next) => setPref("showInNotch", next)}
          />
        </SettingsRows>
      </Section>

      <Section label="Links and shortcuts">
        <SettingsRows>
          <SettingsSegmentRow
            title="Open links in"
            value={prefs.linkOpenBehavior}
            options={LINK_OPENS}
            onChange={(v) => setPref("linkOpenBehavior", v)}
          />
          <SettingsSettingRow
            title="Quick capture shortcut"
            control={
              <ShortcutRecorder
                value={prefs.quickCaptureShortcut}
                bind={bindQuickCapture}
                onBound={(a) => setPref("quickCaptureShortcut", a)}
              />
            }
          />
          <SettingsSettingRow title="Hand it to Arden" control={<HandCaptureShortcut />} />
          <SettingsSegmentRow
            title="Aside shortcut"
            value={prefs.asideChord}
            options={ASIDE_CHORD_OPTIONS}
            onChange={(next) => setPref("asideChord", next)}
          />
        </SettingsRows>
      </Section>

      <Section label="Updates">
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

function ShortcutKeys({ accelerator }: { accelerator: string }) {
  if (!accelerator) return "Disabled";
  return <Kbd keys={formatAccelerator(accelerator)} aria-label={formatAccelerator(accelerator)} />;
}

function ShortcutRecorder({
  value,
  bind,
  onBound,
  startRecording = false,
  onDone
}: {
  value: string;
  bind: (shortcut: string) => Promise<boolean>;
  onBound: (accelerator: string) => void;
  startRecording?: boolean;
  onDone?: (bound: boolean) => void;
}) {
  const [recording, setRecording] = useState(startRecording);
  const { error, fail: setError } = useMutationState();
  const ref = useRef<HTMLButtonElement>(null);

  useSubscription(() => {
    if (!recording) return;
    const previous = value;
    let bound = false;
    let active = true;
    let submitting = false;
    const released = bind("").catch(() => false);

    const record = async (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(false);
        onDone?.(false);
        return;
      }
      if (submitting) return;
      const accelerator = eventToAccelerator(event);
      if (!accelerator) return;
      submitting = true;
      const ok = (await released) && active && (await bind(accelerator).catch(() => false));
      if (!active) return;
      if (ok) {
        bound = true;
        onBound(accelerator);
        setError(null);
      } else {
        setError(`'${formatAccelerator(accelerator)}' is already in use.`);
      }
      setRecording(false);
      onDone?.(ok);
    };
    const handler = (event: KeyboardEvent) => void record(event);
    window.addEventListener("keydown", handler, true);
    return () => {
      active = false;
      window.removeEventListener("keydown", handler, true);
      if (!bound) void bind(previous).catch(() => false);
    };
  }, [recording]);

  return (
    <Stack end gap="xs">
      <Button
        ref={ref}
        onClick={() => setRecording((r) => !r)}
        steady
        active={recording}
        tone={recording ? "accent" : undefined}
      >
        <BlurSwap swapKey={recording ? "recording" : value || "disabled"}>
          {recording ? "Press a shortcut…" : <ShortcutKeys accelerator={value} />}
        </BlurSwap>
      </Button>
      {error && (
        <InlineError className="text-right max-w-[var(--setting-error-measure)]">
          {error}
        </InlineError>
      )}
    </Stack>
  );
}

function handShortcutMode(value: string): HandShortcutMode {
  if (value === HAND_CAPTURE_BOTH_COMMAND) return "both";
  return value === "" ? "off" : "custom";
}

function HandCaptureShortcut() {
  const value = useStore((s) => s.prefs.handCaptureShortcut);
  const setPref = useStore((s) => s.setPref);
  const [choosingCustom, setChoosingCustom] = useState(false);
  const { error, run, reset } = useMutationState();
  const bound = handShortcutMode(value);
  const mode: HandShortcutMode = choosingCustom ? "custom" : bound;

  const choose = async (next: HandShortcutMode) => {
    if (next === "custom") {
      reset();
      if (bound !== "custom") setChoosingCustom(true);
      return;
    }
    setChoosingCustom(false);
    const shortcut = next === "both" ? HAND_CAPTURE_BOTH_COMMAND : "";
    await run(async () => {
      if (!(await bindHandCapture(shortcut).catch(() => false)))
        throw new Error("The shortcut could not be set.");
      setPref("handCaptureShortcut", shortcut);
    });
  };

  return (
    <Stack end gap="sm">
      <SettingsSegmented
        label="Hand it to Arden shortcut"
        value={mode}
        options={HAND_MODES}
        onChange={(next) => void choose(next)}
      />
      {mode === "custom" && (
        <ShortcutRecorder
          key={choosingCustom ? "choosing" : "bound"}
          value={value}
          bind={bindHandCapture}
          startRecording={choosingCustom}
          onBound={(a) => setPref("handCaptureShortcut", a)}
          onDone={() => setChoosingCustom(false)}
        />
      )}
      {error && (
        <InlineError className="text-right max-w-[var(--setting-error-measure)]">
          {error}
        </InlineError>
      )}
    </Stack>
  );
}
