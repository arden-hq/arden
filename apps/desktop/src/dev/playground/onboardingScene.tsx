import { useId, useRef, useState, type ReactNode } from "react";
import {
  AnimatePresence,
  motion,
  useIsPresent,
  useReducedMotionConfig,
  type Transition
} from "motion/react";
import { MotionPolicy } from "@/components/MotionPolicy";
import { ArdenMark } from "@/components/brand/ArdenMark";
import { Check, ChevronLeft, RotateCcw, ShieldCheck } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { StageGrain } from "@/components/workspace/StageGrain";
import { approvalModeOf } from "@/domain/approval/approvalModes";
import { readStored, removeStored, sessionArea, writeStored } from "@/lib/data/storage";
import { useEventListener } from "@/lib/react/useEventListener";
import { useTimeout } from "@/lib/react/useTimeout";
import { ICON } from "@/lib/theme/icons";
import { ACCENT_PALETTES, DEFAULT_ACCENT } from "@/lib/theme/palettes";
import { ASIDE_CHORD, ASIDE_CHORD_LABEL } from "@/stores/pref-types";
import type { ThemeChoice } from "@/stores";
import {
  BEAT,
  INSTANT,
  INTRO_RISE,
  RAIL_PILL,
  RAIL_SURFACE,
  SERIF_HERO,
  SERIF_ITALIC,
  SERIF_STEP,
  STAGE_ENTER,
  STAGE_EXIT,
  STEP_ENTER,
  STEP_EXIT,
  STEP_HOLD,
  STEP_TRAVEL,
  WINDOW,
  WINDOW_SHELL,
  accentVarsOf,
  cornerVarsOf
} from "./onboardingLook";
import {
  CONNECTIONS,
  MODEL_COUNT,
  PROVIDERS,
  type ListedProvider,
  type ProviderId
} from "./onboardingMarks";
import {
  AppearanceStep,
  ConnectionsStep,
  MacStep,
  ModelStep,
  PermissionsStep,
  type OnboardingDraft
} from "./onboardingSteps";
import type { PlaygroundScene } from "./scenes";

type Stage = "intro" | "setup" | "restarting" | "opening";
type SetupStep = "model" | "mac" | "permissions" | "connections" | "appearance";

const SESSION_KEY = "arden.playground.onboarding.v4";

interface PersistedOnboarding {
  readonly stage: "intro" | "setup" | "opening";
  readonly step: SetupStep;
  readonly draft: OnboardingDraft;
}

function isSetupStep(value: unknown): value is SetupStep {
  return (
    value === "model" ||
    value === "mac" ||
    value === "permissions" ||
    value === "connections" ||
    value === "appearance"
  );
}

function isPersistedStage(value: unknown): value is PersistedOnboarding["stage"] {
  return value === "intro" || value === "setup" || value === "opening";
}

function isPermissionState(value: unknown): value is OnboardingDraft["permissions"]["fullDisk"] {
  return value === "idle" || value === "needs_restart" || value === "allowed";
}

function decodePersisted(parsed: unknown): PersistedOnboarding | undefined {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  if (!("stage" in parsed) || !("step" in parsed) || !("draft" in parsed)) return undefined;
  if (!isPersistedStage(parsed.stage) || !isSetupStep(parsed.step)) return undefined;
  const draft = parsed.draft;
  if (typeof draft !== "object" || draft === null || !("permissions" in draft)) return undefined;
  const perms = draft.permissions;
  if (
    typeof perms !== "object" ||
    perms === null ||
    !("fullDisk" in perms) ||
    !("screen" in perms) ||
    !("notifications" in perms) ||
    !("microphone" in perms) ||
    !isPermissionState(perms.fullDisk) ||
    !isPermissionState(perms.screen) ||
    !isPermissionState(perms.notifications) ||
    !isPermissionState(perms.microphone)
  ) {
    return undefined;
  }
  const base = makeInitialDraft(null);
  return {
    stage: parsed.stage,
    step: parsed.step,
    draft: {
      ...base,
      ...draft,
      permissions: {
        fullDisk: perms.fullDisk,
        screen: perms.screen,
        notifications: perms.notifications,
        microphone: perms.microphone
      }
    }
  };
}

function readPersisted(): PersistedOnboarding | null {
  return readStored(SESSION_KEY, decodePersisted, sessionArea) ?? null;
}

function writePersisted(next: PersistedOnboarding): void {
  writeStored(SESSION_KEY, next, sessionArea);
}

function clearPersisted(): void {
  removeStored(SESSION_KEY, sessionArea);
}

interface StepSpec {
  readonly id: SetupStep;
  readonly railLabel: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly optional: boolean;
}

const STEP_BY_ID: Record<SetupStep, StepSpec> = {
  model: {
    id: "model",
    railLabel: "Model",
    heading: "Connect a model",
    subtitle: "Sign in with ChatGPT or bring your own API key or local server.",
    optional: false
  },
  mac: {
    id: "mac",
    railLabel: "This Mac",
    heading: "Set up this Mac",
    subtitle: "Startup behavior and global shortcuts.",
    optional: true
  },
  permissions: {
    id: "permissions",
    railLabel: "Permissions",
    heading: "Safety and access",
    subtitle: "Choose when Arden asks first and which macOS permissions to grant.",
    optional: true
  },
  connections: {
    id: "connections",
    railLabel: "Connections",
    heading: "Connect your tools",
    subtitle: "Read mail, calendar, docs and issues right from Arden.",
    optional: true
  },
  appearance: {
    id: "appearance",
    railLabel: "Appearance",
    heading: "Make it yours",
    subtitle: "Pick your theme, accent color and corner shape.",
    optional: true
  }
};

const SETUP_STEPS: readonly StepSpec[] = [
  STEP_BY_ID.model,
  STEP_BY_ID.mac,
  STEP_BY_ID.permissions,
  STEP_BY_ID.connections,
  STEP_BY_ID.appearance
];

const STEP_INDEX: Record<SetupStep, number> = {
  model: 0,
  mac: 1,
  permissions: 2,
  connections: 3,
  appearance: 4
};

const LIGHTS = [
  { fill: "#ff5f57", glyph: "M4 4l4 4M8 4l-4 4" },
  { fill: "#febc2e", glyph: "M3.5 6h5" },
  { fill: "#28c840", glyph: "M4.2 4.2h3.6v3.6M7.8 7.8 4.2 4.2" }
] as const;

const THEME_LABEL: Record<ThemeChoice, string> = {
  light: "Light",
  dark: "Dark",
  system: "System"
};

function makeInitialDraft(savedProvider: ProviderId | null = null): OnboardingDraft {
  return {
    savedProvider,
    savedModelsCount: MODEL_COUNT,
    openAtLogin: true,
    keepAwake: true,
    asideChord: ASIDE_CHORD.optCmd,
    quickCapture: true,
    approvalMode: "safe",
    permissions: {
      fullDisk: "idle",
      screen: "idle",
      notifications: "allowed",
      microphone: "idle"
    },
    connections: {
      gmail: false,
      calendar: false,
      drive: false,
      github: false,
      linear: false,
      notion: false
    },
    theme: "system",
    accent: DEFAULT_ACCENT,
    cornerProfile: "round",
    notificationLevel: "needs_you"
  };
}

function useReduced(): boolean {
  return useReducedMotionConfig() ?? false;
}

function TrafficLights(): React.JSX.Element {
  return (
    <div className="flex gap-2" data-reveal-scope="" aria-hidden="true">
      {LIGHTS.map((light) => (
        <span
          key={light.fill}
          className="relative size-3 rounded-full"
          style={{ background: light.fill, boxShadow: "inset 0 0 0 0.5px rgb(0 0 0 / 0.14)" }}
        >
          <svg viewBox="0 0 12 12" className="absolute inset-0" data-reveal="">
            <path
              d={light.glyph}
              stroke="rgb(0 0 0 / 0.5)"
              strokeWidth={1.1}
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </span>
      ))}
    </div>
  );
}

function stepBadgeClass(active: boolean, done: boolean): string {
  if (done) return "bg-[var(--success-bg)] text-ok";
  if (active) return "bg-accent text-[color:var(--on-accent)]";
  return "border border-line-strong text-muted";
}

function pendingHoldMs(
  pendingSave: { readonly provider: ProviderId; readonly modelsCount: number } | null
): number | null {
  if (pendingSave === null) return null;
  return pendingSave.provider === "chatgpt" ? STEP_HOLD.signIn : STEP_HOLD.check;
}

function pendingStatusLabel(
  pendingSave: { readonly provider: ProviderId; readonly modelsCount: number } | null
): string {
  if (pendingSave === null) return "";
  return pendingSave.provider === "chatgpt" ? "Signing in…" : "Checking…";
}

function summaryForStep(step: SetupStep, draft: OnboardingDraft): string {
  switch (step) {
    case "model":
      return draft.savedProvider === null ? "Required" : PROVIDERS[draft.savedProvider].label;
    case "mac": {
      const aside = ASIDE_CHORD_LABEL[draft.asideChord];
      return draft.openAtLogin ? `At login · ${aside}` : `Aside ${aside}`;
    }
    case "permissions": {
      const states = Object.values(draft.permissions);
      const needsRestart = states.some((state) => state === "needs_restart");
      const granted = states.filter((state) => state === "allowed").length;
      const mode = approvalModeOf(draft.approvalMode).label;
      if (needsRestart) return "Restart needed";
      return granted > 0 ? `${mode} · ${granted} allowed` : mode;
    }
    case "connections": {
      const added = CONNECTIONS.filter((item) => draft.connections[item.id]);
      if (added.length === 0) return "Optional";
      if (added.length <= 2) return added.map((item) => item.label).join(", ");
      return `${added.length} added`;
    }
    case "appearance": {
      const palette = ACCENT_PALETTES.find((entry) => entry.id === draft.accent)?.name ?? "Slate";
      return `${THEME_LABEL[draft.theme]} · ${palette}`;
    }
  }
}

function isStepDone(step: SetupStep, current: SetupStep, draft: OnboardingDraft): boolean {
  if (step === "model") return draft.savedProvider !== null;
  return STEP_INDEX[step] < STEP_INDEX[current];
}

function IntroView({
  still,
  onStart
}: {
  readonly still: boolean;
  readonly onStart: () => void;
}): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  const rise = (delay: number): Transition => (reduced ? INSTANT : { ...INTRO_RISE, delay });

  return (
    <motion.div
      key="intro"
      className={`absolute inset-[var(--stage-inset)] isolate overflow-hidden rounded-stage bg-bg shadow-[var(--stage-shadow)] flex flex-col items-center justify-center px-8 text-center ${present ? "" : "pointer-events-none"}`}
      inert={!present}
      initial={still ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: reduced ? 1 : 0.985, transition: reduced ? INSTANT : STAGE_EXIT }}
      transition={reduced ? INSTANT : STAGE_ENTER}
    >
      <StageGrain centered />
      <motion.div
        className="relative z-[var(--z-raised)] text-ink"
        initial={still ? false : { opacity: 0, y: 10, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={rise(BEAT.mark)}
      >
        <ArdenMark size={ICON.HERO * 2} />
      </motion.div>
      <motion.h1
        className="relative z-[var(--z-raised)] m-0 mt-4 text-ink"
        style={SERIF_HERO}
        initial={still ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={rise(BEAT.title)}
      >
        Arden
      </motion.h1>
      <motion.p
        className="relative z-[var(--z-raised)] m-0 mt-2.5 max-w-xs text-body text-muted"
        initial={still ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={rise(BEAT.subtitle)}
      >
        Your local-first workspace for Mac.
      </motion.p>
      <motion.div
        className="relative z-[var(--z-raised)] mt-7"
        initial={still ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={rise(BEAT.action)}
      >
        <Button variant="primary" size="lg" className="px-6" onClick={onStart}>
          Get started
        </Button>
      </motion.div>
    </motion.div>
  );
}

function RestartingView({ still }: { readonly still: boolean }): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  return (
    <motion.div
      key="restarting"
      className={`absolute inset-[var(--stage-inset)] isolate overflow-hidden rounded-stage bg-bg shadow-[var(--stage-shadow)] flex flex-col items-center justify-center gap-3 ${present ? "" : "pointer-events-none"}`}
      inert={!present}
      initial={still || reduced ? false : { opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, transition: reduced ? INSTANT : STAGE_EXIT }}
      transition={reduced ? INSTANT : STAGE_ENTER}
    >
      <StageGrain centered />
      <div className="relative z-[var(--z-raised)] text-ink">
        <ArdenMark size={ICON.HERO * 2} />
      </div>
      <span className="relative z-[var(--z-raised)] text-muted" style={SERIF_ITALIC}>
        Restarting Arden…
      </span>
      <span className="relative z-[var(--z-raised)] text-metadata text-muted">
        Returning to Permissions
      </span>
    </motion.div>
  );
}

function OpeningView({
  still,
  onReplay
}: {
  readonly still: boolean;
  readonly onReplay: () => void;
}): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  return (
    <motion.div
      key="opening"
      className={`absolute inset-[var(--stage-inset)] isolate overflow-hidden rounded-stage bg-bg shadow-[var(--stage-shadow)] flex flex-col items-center justify-center gap-3 ${present ? "" : "pointer-events-none"}`}
      inert={!present}
      initial={still || reduced ? false : { opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, transition: reduced ? INSTANT : STAGE_EXIT }}
      transition={reduced ? INSTANT : STAGE_ENTER}
    >
      <StageGrain centered />
      <div className="relative z-[var(--z-raised)] text-ink">
        <ArdenMark size={ICON.HERO * 2} />
      </div>
      <span className="relative z-[var(--z-raised)] text-muted" style={SERIF_ITALIC}>
        Opening Arden…
      </span>
      <div className="relative z-[var(--z-raised)] mt-2">
        <Button variant="ghost" size="sm" leadingIcon={RotateCcw} onClick={onReplay}>
          Replay
        </Button>
      </div>
    </motion.div>
  );
}

const STEP_VARIANTS = {
  enter: ({ direction, reduced }: { readonly direction: 1 | -1; readonly reduced: boolean }) => ({
    opacity: 0,
    y: reduced ? 0 : STEP_TRAVEL * direction
  }),
  center: ({ reduced }: { readonly direction: 1 | -1; readonly reduced: boolean }) => ({
    opacity: 1,
    y: 0,
    transition: reduced ? INSTANT : STEP_ENTER
  }),
  exit: ({ direction, reduced }: { readonly direction: 1 | -1; readonly reduced: boolean }) => ({
    opacity: 0,
    y: reduced ? 0 : -STEP_TRAVEL * direction,
    transition: reduced ? INSTANT : STEP_EXIT
  })
};

function SetupRail({
  scopeId,
  step,
  draft,
  onSelect
}: {
  readonly scopeId: string;
  readonly step: SetupStep;
  readonly draft: OnboardingDraft;
  readonly onSelect: (next: SetupStep) => void;
}): React.JSX.Element {
  const reduced = useReduced();
  return (
    <aside
      className="relative flex h-full shrink-0 flex-col px-2.5 pb-4 pt-12"
      style={RAIL_SURFACE}
    >
      <nav aria-label="Setup steps" className="flex flex-col gap-0.5">
        {SETUP_STEPS.map((item, index) => {
          const active = item.id === step;
          const done = !active && isStepDone(item.id, step, draft);
          const summary = summaryForStep(item.id, draft);
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? "step" : undefined}
              onClick={() => onSelect(item.id)}
              className="relative flex items-center gap-2.5 rounded-control px-2.5 py-2 text-left transition-colors hover:bg-[var(--state-hover-bg)]"
            >
              {active && (
                <motion.span
                  layoutId={`onb-rail-active-${scopeId}`}
                  className="pointer-events-none absolute inset-0 rounded-control bg-[var(--state-selected-bg)]"
                  transition={reduced ? INSTANT : RAIL_PILL}
                />
              )}
              <span
                className={`relative grid size-5 shrink-0 place-items-center rounded-full text-metadata font-medium tabular-nums transition-colors duration-[var(--motion-snap)] ${stepBadgeClass(
                  active,
                  done
                )}`}
              >
                {done ? <Check size={ICON.XS} /> : index + 1}
              </span>
              <div className="relative min-w-0 flex-1">
                <div
                  className={`truncate text-label font-medium leading-4 ${
                    active ? "text-ink" : "text-ink-soft"
                  }`}
                >
                  {item.railLabel}
                </div>
                <div className="mt-0.5 truncate text-metadata leading-3.5 text-muted">
                  {summary}
                </div>
              </div>
            </button>
          );
        })}
      </nav>

      <div className="mt-auto flex items-center gap-1.5 px-2.5 pt-3 text-metadata text-muted">
        <ShieldCheck size={ICON.XS} className="shrink-0" />
        <span>Stored on this Mac</span>
      </div>
    </aside>
  );
}

function StepSlide({
  direction,
  still,
  children
}: {
  readonly direction: 1 | -1;
  readonly still: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  return (
    <motion.div
      custom={{ direction, reduced }}
      variants={STEP_VARIANTS}
      initial={still ? false : "enter"}
      animate="center"
      exit="exit"
      inert={!present}
      className={`flex h-full flex-col px-7 pb-4 pt-6 ${present ? "" : "pointer-events-none"}`}
    >
      {children}
    </motion.div>
  );
}

function SetupWorkspace({
  scopeId,
  step,
  direction,
  draft,
  editingProvider,
  busy,
  still,
  onSelectStep,
  onPatchDraft,
  onSignInChatGpt,
  onPickProvider,
  onCancelEdit,
  onSaveProvider,
  onRestart,
  onBack,
  onNext,
  onSkip
}: {
  readonly scopeId: string;
  readonly step: SetupStep;
  readonly direction: 1 | -1;
  readonly draft: OnboardingDraft;
  readonly editingProvider: ListedProvider | null;
  readonly busy: boolean;
  readonly still: boolean;
  readonly onSelectStep: (next: SetupStep) => void;
  readonly onPatchDraft: (patch: Partial<OnboardingDraft>) => void;
  readonly onSignInChatGpt: () => void;
  readonly onPickProvider: (id: ListedProvider) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveProvider: (id: ListedProvider, modelsCount: number) => void;
  readonly onRestart: () => void;
  readonly onBack: () => void;
  readonly onNext: () => void;
  readonly onSkip: () => void;
}): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  const spec = STEP_BY_ID[step];
  const isLast = step === "appearance";
  const nextDisabled = busy || ((step === "model" || isLast) && draft.savedProvider === null);

  return (
    <motion.div
      key="setup"
      className={`absolute inset-0 flex ${present ? "" : "pointer-events-none"}`}
      inert={!present}
      initial={still || reduced ? false : { opacity: 0, scale: 1.006 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: reduced ? 1 : 0.99, transition: reduced ? INSTANT : STAGE_EXIT }}
      transition={reduced ? INSTANT : STAGE_ENTER}
    >
      <SetupRail scopeId={scopeId} step={step} draft={draft} onSelect={onSelectStep} />

      <div className="relative isolate my-[var(--stage-inset)] mr-[var(--stage-inset)] flex min-w-0 flex-1 flex-col overflow-hidden rounded-stage bg-bg shadow-[var(--stage-shadow)]">
        <StageGrain centered={false} dimmed />

        <div className="relative z-[var(--z-raised)] flex-1 overflow-hidden">
          <AnimatePresence mode="wait" initial={false} custom={{ direction, reduced }}>
            <StepSlide key={step} direction={direction} still={still}>
              <div className="mb-4 shrink-0">
                <h2 className="m-0 text-ink" style={SERIF_STEP}>
                  {spec.heading}
                </h2>
                <p className="m-0 mt-1 text-label text-muted">{spec.subtitle}</p>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {step === "model" && (
                  <ModelStep
                    draft={draft}
                    editingProvider={editingProvider}
                    busy={busy}
                    still={still}
                    onSignInChatGpt={onSignInChatGpt}
                    onPickProvider={onPickProvider}
                    onCancelEdit={onCancelEdit}
                    onSaveProvider={onSaveProvider}
                  />
                )}
                {step === "mac" && <MacStep draft={draft} onPatch={onPatchDraft} />}
                {step === "permissions" && (
                  <PermissionsStep
                    draft={draft}
                    restarting={busy}
                    onPatch={onPatchDraft}
                    onRestart={onRestart}
                  />
                )}
                {step === "connections" && <ConnectionsStep draft={draft} onPatch={onPatchDraft} />}
                {step === "appearance" && <AppearanceStep draft={draft} onPatch={onPatchDraft} />}
              </div>
            </StepSlide>
          </AnimatePresence>
        </div>

        <footer className="relative z-[var(--z-raised)] flex h-14 shrink-0 items-center justify-between border-t border-line px-7">
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={ChevronLeft}
            disabled={busy}
            onClick={onBack}
          >
            Back
          </Button>
          <div className="flex items-center gap-2">
            {spec.optional && !isLast && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={onSkip}>
                Skip
              </Button>
            )}
            <Button variant="primary" size="md" disabled={nextDisabled} onClick={onNext}>
              {isLast ? "Open Arden" : "Continue"}
            </Button>
          </div>
        </footer>
      </div>
    </motion.div>
  );
}

function OnboardingWindowInner({
  initialStage = "intro",
  initialStep = "model",
  initialSavedProvider = null,
  still = false
}: {
  readonly initialStage?: Stage;
  readonly initialStep?: SetupStep;
  readonly initialSavedProvider?: ProviderId | null;
  readonly still?: boolean;
}): React.JSX.Element {
  const restored = still ? null : readPersisted();
  const [stage, setStage] = useState<Stage>(() => restored?.stage ?? initialStage);
  const [step, setStep] = useState<SetupStep>(() => restored?.step ?? initialStep);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [draft, setDraft] = useState<OnboardingDraft>(
    () => restored?.draft ?? makeInitialDraft(initialSavedProvider)
  );
  const [editingProvider, setEditingProvider] = useState<ListedProvider | null>(null);
  const [pendingSave, setPendingSave] = useState<{
    readonly provider: ProviderId;
    readonly modelsCount: number;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scopeId = useId();
  const busy = pendingSave !== null || stage === "restarting";

  const persist = (
    nextStage: "intro" | "setup" | "opening",
    nextStep: SetupStep,
    nextDraft: OnboardingDraft
  ) => {
    if (!still) writePersisted({ stage: nextStage, step: nextStep, draft: nextDraft });
  };

  useTimeout(() => {
    if (pendingSave === null) return;
    const nextDraft: OnboardingDraft = {
      ...draft,
      savedProvider: pendingSave.provider,
      savedModelsCount: pendingSave.modelsCount
    };
    setDraft(nextDraft);
    setEditingProvider(null);
    setPendingSave(null);
    setDirection(1);
    setStep("mac");
    persist("setup", "mac", nextDraft);
    if (!still) rootRef.current?.focus({ preventScroll: true });
  }, pendingHoldMs(pendingSave));

  useTimeout(
    () => {
      if (stage !== "restarting") return;
      const nextDraft: OnboardingDraft = {
        ...draft,
        permissions: {
          fullDisk:
            draft.permissions.fullDisk === "needs_restart" ? "allowed" : draft.permissions.fullDisk,
          screen:
            draft.permissions.screen === "needs_restart" ? "allowed" : draft.permissions.screen,
          notifications: draft.permissions.notifications,
          microphone: draft.permissions.microphone
        }
      };
      setDraft(nextDraft);
      setStage("setup");
      setStep("permissions");
      persist("setup", "permissions", nextDraft);
      if (!still) rootRef.current?.focus({ preventScroll: true });
    },
    stage === "restarting" ? STEP_HOLD.restart : null
  );

  const patchDraft = (patch: Partial<OnboardingDraft>) => {
    const nextDraft: OnboardingDraft = { ...draft, ...patch };
    setDraft(nextDraft);
    const persistedStage = stage === "restarting" ? "setup" : stage;
    persist(persistedStage, step, nextDraft);
  };

  const goStep = (next: SetupStep) => {
    if (busy) return;
    setEditingProvider(null);
    setDirection(STEP_INDEX[next] >= STEP_INDEX[step] ? 1 : -1);
    setStep(next);
    persist("setup", next, draft);
    if (!still) rootRef.current?.focus({ preventScroll: true });
  };

  const goBack = () => {
    if (busy) return;
    if (step === "model" && editingProvider !== null) {
      setEditingProvider(null);
      if (!still) rootRef.current?.focus({ preventScroll: true });
      return;
    }
    const idx = STEP_INDEX[step];
    if (idx === 0) {
      setStage("intro");
      persist("intro", "model", draft);
      if (!still) rootRef.current?.focus({ preventScroll: true });
      return;
    }
    const prev = SETUP_STEPS[idx - 1];
    if (prev !== undefined) goStep(prev.id);
  };

  const goNext = () => {
    if (busy) return;
    const idx = STEP_INDEX[step];
    const next = SETUP_STEPS[idx + 1];
    if (next === undefined) {
      if (draft.savedProvider === null) {
        goStep("model");
        return;
      }
      setStage("opening");
      persist("opening", step, draft);
      if (!still) rootRef.current?.focus({ preventScroll: true });
      return;
    }
    goStep(next.id);
  };

  const triggerRestart = () => {
    if (busy) return;
    persist("setup", step, draft);
    setStage("restarting");
  };

  useEventListener(
    window,
    "keydown",
    (event) => {
      if (still || event.defaultPrevented || event.repeat || stage !== "setup") return;
      if (!rootRef.current?.contains(document.activeElement)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        goBack();
      }
    },
    { enabled: !still }
  );

  const replay = () => {
    const fresh = makeInitialDraft(initialSavedProvider);
    setPendingSave(null);
    setEditingProvider(null);
    setDraft(fresh);
    setDirection(1);
    setStep("model");
    setStage("intro");
    if (!still) {
      clearPersisted();
      rootRef.current?.focus({ preventScroll: true });
    }
  };

  const resolvedTheme: "light" | "dark" | undefined =
    draft.theme === "system" ? undefined : draft.theme;
  const windowStyle = {
    ...WINDOW_SHELL,
    ...(resolvedTheme ? { colorScheme: resolvedTheme } : {}),
    ...accentVarsOf(draft.accent),
    ...cornerVarsOf(draft.cornerProfile)
  };
  const liveStatus = stage === "restarting" ? "Restarting Arden…" : pendingStatusLabel(pendingSave);

  return (
    <div className="flex flex-col items-center gap-3">
      <div
        ref={rootRef}
        tabIndex={still ? undefined : -1}
        data-theme={resolvedTheme}
        data-corners={draft.cornerProfile}
        className="relative overflow-hidden outline-none select-none transition-colors duration-[var(--motion-base)]"
        style={windowStyle}
      >
        <div className="pointer-events-auto absolute left-4 top-4 z-20">
          <TrafficLights />
        </div>
        {!still && (
          <span className="sr-only" role="status" aria-live="polite">
            {liveStatus}
          </span>
        )}
        <AnimatePresence initial={false}>
          {stage === "intro" && (
            <IntroView
              key="intro"
              still={still}
              onStart={() => {
                setStage("setup");
                setStep("model");
                persist("setup", "model", draft);
                if (!still) rootRef.current?.focus({ preventScroll: true });
              }}
            />
          )}

          {stage === "setup" && (
            <SetupWorkspace
              key="setup"
              scopeId={scopeId}
              step={step}
              direction={direction}
              draft={draft}
              editingProvider={editingProvider}
              busy={busy}
              still={still}
              onSelectStep={goStep}
              onPatchDraft={patchDraft}
              onSignInChatGpt={() => {
                if (!busy) setPendingSave({ provider: "chatgpt", modelsCount: MODEL_COUNT });
              }}
              onPickProvider={(id) => {
                if (!busy) setEditingProvider(id);
              }}
              onCancelEdit={() => setEditingProvider(null)}
              onSaveProvider={(id, modelsCount) => {
                if (!busy) setPendingSave({ provider: id, modelsCount });
              }}
              onRestart={triggerRestart}
              onBack={goBack}
              onNext={goNext}
              onSkip={goNext}
            />
          )}

          {stage === "restarting" && <RestartingView key="restarting" still={still} />}

          {stage === "opening" && <OpeningView key="opening" still={still} onReplay={replay} />}
        </AnimatePresence>
      </div>

      {!still && stage !== "opening" && stage !== "restarting" && (
        <Button variant="ghost" size="sm" leadingIcon={RotateCcw} onClick={replay}>
          Replay
        </Button>
      )}
    </div>
  );
}

function OnboardingWindow(props: {
  readonly initialStage?: Stage;
  readonly initialStep?: SetupStep;
  readonly initialSavedProvider?: ProviderId | null;
  readonly still?: boolean;
}): React.JSX.Element {
  return (
    <MotionPolicy>
      <OnboardingWindowInner {...props} />
    </MotionPolicy>
  );
}

const CONTACT_STATES: readonly {
  readonly label: string;
  readonly stage: Stage;
  readonly step?: SetupStep;
  readonly savedProvider?: ProviderId | null;
}[] = [
  { label: "Welcome", stage: "intro" },
  { label: "1 · Model", stage: "setup", step: "model" },
  { label: "2 · This Mac", stage: "setup", step: "mac", savedProvider: "anthropic" },
  { label: "3 · Permissions", stage: "setup", step: "permissions", savedProvider: "anthropic" },
  { label: "4 · Connections", stage: "setup", step: "connections", savedProvider: "anthropic" },
  { label: "5 · Appearance", stage: "setup", step: "appearance", savedProvider: "anthropic" }
];

function AllStatesFrame(): React.JSX.Element {
  return (
    <div className="grid grid-cols-1 gap-8 2xl:grid-cols-2">
      {CONTACT_STATES.map((item) => (
        <div key={item.label} className="grid gap-2 justify-items-start">
          <span className="px-1 text-metadata text-muted">{item.label}</span>
          <OnboardingWindow
            initialStage={item.stage}
            {...(item.step ? { initialStep: item.step } : {})}
            initialSavedProvider={item.savedProvider ?? null}
            still
          />
        </div>
      ))}
    </div>
  );
}

export const ONBOARDING_SCENE: PlaygroundScene = {
  id: "onboarding",
  label: "Onboarding",
  frames: [
    {
      id: "interactive",
      label: "Live onboarding",
      caption: `${WINDOW.width}×${WINDOW.height} standalone setup window`,
      bare: true,
      render: () => <OnboardingWindow />
    },
    {
      id: "steps",
      label: "All states",
      caption: "Welcome + all 5 setup steps",
      bare: true,
      render: () => <AllStatesFrame />
    }
  ]
};
