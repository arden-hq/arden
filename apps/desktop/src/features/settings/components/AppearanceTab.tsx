import { Button } from "@/components/ui/Button";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Kbd } from "@/components/ui/Kbd";
import { useEffect, useRef, useState } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { InlineError } from "@/components/ui/InlineError";
import { handCaptureBridge, quickCaptureBridge } from "@/lib/desktop/bridge";
import clsx from "clsx";
import {
  DEFAULT_PREFS,
  HAND_CAPTURE_BOTH_COMMAND,
  useStore,
  type CornerProfile,
  type DictationEngine,
  type LinkOpenBehavior,
  type NotificationLevel,
  type Prefs,
  type ReadingTextSize,
  type ReduceMotion,
  type ThemeChoice,
  type ThinkingIntensity
} from "@/stores";
import { READING_WIDTHS } from "@/hooks/useReadingWidthEffect";
import { READING_TEXT_SIZES } from "@/hooks/useReadingTextSizeEffect";
import { INTERFACE_SIZE_RANGE, useInterfaceZoom } from "@/hooks/useInterfaceZoom";
import { Slider } from "@/components/ui/Slider";
import { eventToAccelerator, formatAccelerator } from "@/lib/format/accelerator";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { Swatches, type SwatchOption } from "@/components/ui/Swatches";
import { createTabs } from "@/components/ui/Tabs";
import { ACCENT_PALETTES } from "@/lib/theme/palettes";
import { THINKING_INTENSITIES } from "@/lib/theme/thinkingIndicator";
import { RestoreDefaults } from "@/features/settings/components/RestoreDefaults";
import { Section } from "@/components/layout/Layout";
import {
  SettingsPageAction,
  SettingsSettingRow
} from "@/features/settings/components/SettingsPage";

const APPEARANCE_KEYS = [
  "theme",
  "accent",
  "cornerProfile",
  "readingWidth",
  "readingTextSize",
  "reduceMotion",
  "thinkingIntensity",
  "showReasoning",
  "linkOpenBehavior",
  "quickCaptureShortcut",
  "handCaptureShortcut",
  "notificationLevel",
  "dictationEngine",
  "automaticUpdates"
] as const;
type AppearanceKey = (typeof APPEARANCE_KEYS)[number];

const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "System" }
];

const CORNER_PROFILES: { id: CornerProfile; label: string }[] = [
  { id: "round", label: "Round" },
  { id: "square", label: "Soft square" }
];

const LINK_OPEN_BEHAVIORS: { id: LinkOpenBehavior; label: string }[] = [
  { id: "system", label: "Your browser" },
  { id: "arden", label: "Arden" }
];

const NOTIFICATION_LEVELS: { id: NotificationLevel; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "needs_you", label: "Questions & approvals" },
  { id: "everything", label: "Everything" }
];

const DICTATION_ENGINES: { id: DictationEngine; label: string }[] = [
  { id: "chatgpt", label: "ChatGPT" },
  { id: "mac", label: "On this Mac" }
];

type HandShortcutMode = "both" | "custom" | "off";
const HAND_SHORTCUT_MODES: { id: HandShortcutMode; label: string }[] = [
  { id: "both", label: "⇧ + both ⌘" },
  { id: "custom", label: "Custom" },
  { id: "off", label: "Off" }
];

const bindQuickCapture = (accelerator: string) => quickCaptureBridge().setShortcut(accelerator);
const bindHandCapture = (shortcut: string): Promise<boolean> =>
  handCaptureBridge()?.setShortcut(shortcut) ?? Promise.resolve(false);

const ThemeTabs = createTabs<ThemeChoice>();
const HandShortcutTabs = createTabs<HandShortcutMode>();
const NotificationTabs = createTabs<NotificationLevel>();
const DictationTabs = createTabs<DictationEngine>();
const CornerTabs = createTabs<CornerProfile>();
const TextSizeTabs = createTabs<ReadingTextSize>();
const MotionTabs = createTabs<ReduceMotion>();
const MOTION_CHOICES: { id: ReduceMotion; label: string }[] = [
  { id: "system", label: "System" },
  { id: "reduce", label: "Reduce" }
];
const LinkOpenTabs = createTabs<LinkOpenBehavior>();
const IntensityTabs = createTabs<ThinkingIntensity>();

export function AppearanceTab() {
  const prefs = useStore((s) => s.prefs);
  const {
    theme,
    accent,
    cornerProfile,
    thinkingIntensity,
    readingWidth,
    readingTextSize,
    reduceMotion,
    showReasoning,
    linkOpenBehavior,
    notificationLevel,
    dictationEngine,
    automaticUpdates
  } = prefs;
  const setPref = useStore((s) => s.setPref);
  const interfaceZoom = useInterfaceZoom();

  const applyAppearance = async (next: Pick<Prefs, AppearanceKey>) => {
    if (next.quickCaptureShortcut !== useStore.getState().prefs.quickCaptureShortcut) {
      const accepted = await quickCaptureBridge().setShortcut(next.quickCaptureShortcut);
      if (!accepted) throw new Error("The shortcut could not be registered.");
    }
    if (next.handCaptureShortcut !== useStore.getState().prefs.handCaptureShortcut) {
      const accepted = await bindHandCapture(next.handCaptureShortcut);
      if (!accepted) throw new Error("The shortcut could not be registered.");
    }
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
          <SettingsSettingRow
            title="Theme"
            control={
              <ThemeTabs.Tabs
                variant="segmented"
                size="sm"
                label="Theme"
                value={theme}
                onChange={(v) => setPref("theme", v)}
                options={THEMES.map((t) => ({ value: t.id, label: t.label }))}
              />
            }
          />
          <SettingsSettingRow
            title="Accent color"
            control={
              <Swatches
                size="standard"
                label="Accent palette"
                value={accent}
                options={ACCENT_SWATCHES}
                onChange={(id) => setPref("accent", id)}
              />
            }
          />
          <SettingsSettingRow
            title="Corner shape"
            control={
              <CornerTabs.Tabs
                variant="segmented"
                size="sm"
                label="Corner shape"
                value={cornerProfile}
                onChange={(v) => setPref("cornerProfile", v)}
              >
                {CORNER_PROFILES.map((p) => (
                  <CornerTabs.Tab key={p.id} value={p.id}>
                    {p.label}
                  </CornerTabs.Tab>
                ))}
              </CornerTabs.Tabs>
            }
          />
          <SettingsSettingRow
            title="Page width"
            control={
              <Slider
                label="Page width"
                value={Math.max(
                  0,
                  READING_WIDTHS.findIndex((width) => width.id === readingWidth)
                )}
                stops={READING_WIDTHS.map((width) => width.label)}
                onChange={(index) => {
                  const width = READING_WIDTHS[index];
                  if (width !== undefined) setPref("readingWidth", width.id);
                }}
              />
            }
          />
          <SettingsSettingRow
            title="Chat text size"
            control={
              <TextSizeTabs.Tabs
                variant="segmented"
                size="sm"
                label="Chat text size"
                value={readingTextSize}
                onChange={(value) => setPref("readingTextSize", value)}
              >
                {READING_TEXT_SIZES.map((size) => (
                  <TextSizeTabs.Tab key={size.id} value={size.id}>
                    {size.label}
                  </TextSizeTabs.Tab>
                ))}
              </TextSizeTabs.Tabs>
            }
          />
          <SettingsSettingRow
            title="Motion"
            control={
              <MotionTabs.Tabs
                variant="segmented"
                size="sm"
                label="Motion"
                value={reduceMotion}
                onChange={(value) => setPref("reduceMotion", value)}
              >
                {MOTION_CHOICES.map((choice) => (
                  <MotionTabs.Tab key={choice.id} value={choice.id}>
                    {choice.label}
                  </MotionTabs.Tab>
                ))}
              </MotionTabs.Tabs>
            }
          />
          <SettingsSettingRow
            title="Interface size"
            control={
              <Slider
                label="Interface size"
                value={interfaceZoom.percent}
                min={INTERFACE_SIZE_RANGE.min}
                max={INTERFACE_SIZE_RANGE.max}
                step={INTERFACE_SIZE_RANGE.step}
                unit="percent"
                onChange={interfaceZoom.setPercent}
              />
            }
          />
        </SettingsRows>
      </Section>

      <Section label="While Arden works">
        <SettingsRows>
          <SettingsSettingRow
            title="Working glow"
            control={
              <IntensityTabs.Tabs
                variant="segmented"
                size="sm"
                label="Working glow"
                value={thinkingIntensity}
                onChange={(value) => setPref("thinkingIntensity", value)}
              >
                {THINKING_INTENSITIES.map((intensity) => (
                  <IntensityTabs.Tab key={intensity.id} value={intensity.id}>
                    {intensity.label}
                  </IntensityTabs.Tab>
                ))}
              </IntensityTabs.Tabs>
            }
          />
          <SettingsSettingRow
            title="Show reasoning"
            control={
              <SwitchControl
                checked={showReasoning}
                onChange={(next) => setPref("showReasoning", next)}
                aria-label="Show reasoning"
              />
            }
          />
          <SettingsSettingRow
            title="Notifications"
            control={
              <NotificationTabs.Tabs
                variant="segmented"
                size="sm"
                label="Notifications"
                value={notificationLevel}
                onChange={(value) => setPref("notificationLevel", value)}
              >
                {NOTIFICATION_LEVELS.map((level) => (
                  <NotificationTabs.Tab key={level.id} value={level.id}>
                    {level.label}
                  </NotificationTabs.Tab>
                ))}
              </NotificationTabs.Tabs>
            }
          />
          <SettingsSettingRow
            title="Dictation"
            control={
              <DictationTabs.Tabs
                variant="segmented"
                size="sm"
                label="Dictation"
                value={dictationEngine}
                onChange={(value) => setPref("dictationEngine", value)}
              >
                {DICTATION_ENGINES.map((engine) => (
                  <DictationTabs.Tab key={engine.id} value={engine.id}>
                    {engine.label}
                  </DictationTabs.Tab>
                ))}
              </DictationTabs.Tabs>
            }
          />
        </SettingsRows>
      </Section>

      <Section label="Links and shortcuts">
        <SettingsRows>
          <SettingsSettingRow
            title="Open links in"
            control={
              <LinkOpenTabs.Tabs
                variant="segmented"
                size="sm"
                label="Open links in"
                value={linkOpenBehavior}
                onChange={(value) => setPref("linkOpenBehavior", value)}
              >
                {LINK_OPEN_BEHAVIORS.map((behavior) => (
                  <LinkOpenTabs.Tab key={behavior.id} value={behavior.id}>
                    {behavior.label}
                  </LinkOpenTabs.Tab>
                ))}
              </LinkOpenTabs.Tabs>
            }
          />
          <SettingsSettingRow
            title="Quick capture shortcut"
            control={
              <ShortcutRecorder
                value={prefs.quickCaptureShortcut}
                bind={bindQuickCapture}
                onBound={(accelerator) => setPref("quickCaptureShortcut", accelerator)}
              />
            }
          />
          <SettingsSettingRow title="Hand it to Arden" control={<HandCaptureShortcut />} />
        </SettingsRows>
      </Section>

      <Section label="Updates">
        <SettingsRows>
          <SettingsSettingRow
            title="Automatic updates"
            control={
              <SwitchControl
                checked={automaticUpdates}
                onChange={(next) => setPref("automaticUpdates", next)}
                aria-label="Automatic updates"
              />
            }
          />
        </SettingsRows>
      </Section>
    </>
  );
}

/** Click-to-record input for the global quick-capture shortcut.
 *
 *  Crucial detail: globally-registered chords are intercepted by the OS
 *  *before* the renderer gets a keydown event. If we left the current
 *  chord bound while recording, the user couldn't press it (or any
 *  other already-bound chord) — the keystroke would summon the quick
 *  window instead of reaching our handler. So we explicitly unregister
 *  during the recording window, then re-register either the new chord
 *  (on success) or the previous one (on cancel / failure). */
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

  useEffect(() => {
    if (!recording) return;

    const previous = value;
    let bound = false;
    let active = true;
    let submitting = false;

    const ready = bind("").catch(() => false);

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
      const unregistered = await ready;
      if (!active) return;
      const ok = unregistered && (await bind(accelerator).catch(() => false));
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
    // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- `previous` snapshots the chord when recording starts; re-running on a later value change would re-snapshot mid-recording
  }, [recording]);

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        ref={ref}
        onClick={() => setRecording((r) => !r)}
        className={clsx("settings-shortcut-record", recording && "is-recording")}
      >
        <BlurSwap swapKey={recording ? "recording" : value || "disabled"}>
          {recording ? "Press a shortcut…" : <ShortcutKeys accelerator={value} />}
        </BlurSwap>
      </Button>
      {error && <InlineError className="text-right max-w-[260px]">{error}</InlineError>}
    </div>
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
  const mode = choosingCustom ? "custom" : bound;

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
    <div className="flex flex-col items-end gap-2">
      <HandShortcutTabs.Tabs
        variant="segmented"
        size="sm"
        label="Hand it to Arden shortcut"
        value={mode}
        onChange={(next) => void choose(next)}
      >
        {HAND_SHORTCUT_MODES.map((option) => (
          <HandShortcutTabs.Tab key={option.id} value={option.id}>
            {option.label}
          </HandShortcutTabs.Tab>
        ))}
      </HandShortcutTabs.Tabs>
      {mode === "custom" && (
        <ShortcutRecorder
          key={choosingCustom ? "choosing" : "bound"}
          value={value}
          bind={bindHandCapture}
          startRecording={choosingCustom}
          onBound={(accelerator) => setPref("handCaptureShortcut", accelerator)}
          onDone={() => setChoosingCustom(false)}
        />
      )}
      {error && <InlineError className="text-right max-w-[260px]">{error}</InlineError>}
    </div>
  );
}

const ACCENT_SWATCHES: readonly SwatchOption<string>[] = ACCENT_PALETTES.map((p) => ({
  value: p.id,
  name: p.name,
  fill: p.light.accent
}));

function ShortcutKeys({ accelerator }: { accelerator: string }) {
  if (!accelerator) return "Disabled";
  return (
    <span className="settings-shortcut-keys" aria-label={formatAccelerator(accelerator)}>
      <Kbd keys={formatAccelerator(accelerator)} />
    </span>
  );
}
