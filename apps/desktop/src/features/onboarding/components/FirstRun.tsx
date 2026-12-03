import { useId, useRef, useState, type ReactNode } from "react";
import type { ChatEndpointService, ChatModelEndpoint } from "@arden-hq/protocol/model-endpoints";
import { useQuery } from "@tanstack/react-query";
import {
  AnimatePresence,
  motion,
  useIsPresent,
  useReducedMotionConfig,
  type Transition
} from "motion/react";
import { fetchServerConfig } from "@/actions/server";
import { listGoogleAccounts } from "@/api/google";
import { getGitHubConnection, listMcpPresets, listMcpServers } from "@/api/mcp";
import { getModelEndpointsApi } from "@/api/modelEndpoints";
import { getRelayStatusApi, type RelayStatus } from "@/api/relay";
import { ArdenMark } from "@/components/brand/ArdenMark";
import { Check, ChevronLeft, ShieldCheck } from "@/components/icons";
import { BareButton, Button } from "@/components/ui/Button";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { StageGrain } from "@/components/workspace/StageGrain";
import { approvalModeOf } from "@/domain/approval/approvalModes";
import { serverHealth } from "@/lib/models/modelServers";
import { useCodexAccount } from "@/hooks/useCodexAccount";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";
import { useModelEndpoints } from "@/hooks/useModelReads";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { queryClient } from "@/lib/data/queryClient";
import { appBridge, permissionsBridge } from "@/lib/desktop/bridge";
import {
  parseSystemPermissions,
  type SystemPermissionId,
  type SystemPermissionSnapshot
} from "@/lib/desktop/systemPermissions";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useEventListener } from "@/lib/react/useEventListener";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import { ACCENT_PALETTES } from "@/lib/theme/palettes";
import { useStore, type ThemeChoice } from "@/stores";
import { ASIDE_CHORD_LABEL, type OnboardingStep } from "@/stores/pref-types";
import {
  BEAT,
  INSTANT,
  INTRO_RISE,
  RAIL_PILL,
  RAIL_SURFACE,
  SERIF_HERO,
  SERIF_STEP,
  STAGE_ENTER,
  STAGE_EXIT,
  STEP_ENTER,
  STEP_EXIT,
  STEP_TRAVEL
} from "./FirstRunLook";
import {
  isOnboardingConnectionAdded,
  ONBOARDING_CONNECTIONS,
  ONBOARDING_PERMISSIONS,
  type OnboardingConnectionsData
} from "./firstRunCatalog";
import {
  AppearanceStep,
  ConnectionsStep,
  MacStep,
  ModelStep,
  PermissionsStep
} from "./FirstRunSteps";

type FirstRunStep = Exclude<OnboardingStep, "kickoff" | "done">;
type SetupStep = Exclude<FirstRunStep, "intro">;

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

const THEME_LABEL: Record<ThemeChoice, string> = {
  light: "Light",
  dark: "Dark",
  system: "System"
};

function settledValue<T>(result: PromiseSettledResult<T>): T | undefined {
  return result.status === "fulfilled" ? result.value : undefined;
}

async function readOnboardingConnections(): Promise<OnboardingConnectionsData> {
  const [google, presets, servers, github] = await Promise.allSettled([
    listGoogleAccounts(),
    listMcpPresets(),
    listMcpServers(),
    getGitHubConnection()
  ]);
  return {
    google: settledValue(google),
    presets: settledValue(presets),
    servers: settledValue(servers),
    github: settledValue(github)
  };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function useReduced(): boolean {
  return useReducedMotionConfig() ?? false;
}

function stepBadgeClass(active: boolean, done: boolean): string {
  if (done) return "bg-[var(--success-bg)] text-ok";
  if (active) return "bg-accent text-[color:var(--on-accent)]";
  return "border border-line-strong text-muted";
}

function IntroView({ onStart }: { readonly onStart: () => void }): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  const rise = (delay: number): Transition => (reduced ? INSTANT : { ...INTRO_RISE, delay });

  return (
    <motion.div
      key="intro"
      className={`absolute inset-[var(--stage-inset)] isolate overflow-hidden rounded-stage bg-bg shadow-[var(--stage-shadow)] flex flex-col items-center justify-center px-8 text-center ${present ? "" : "pointer-events-none"}`}
      inert={!present}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: reduced ? 1 : 0.985, transition: reduced ? INSTANT : STAGE_EXIT }}
      transition={reduced ? INSTANT : STAGE_ENTER}
    >
      <StageGrain centered />
      <motion.div
        className="relative z-[var(--z-raised)] text-ink"
        initial={reduced ? false : { opacity: 0, y: 10, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={rise(BEAT.mark)}
      >
        <ArdenMark size={ICON.HERO * 2} />
      </motion.div>
      <motion.h1
        className="relative z-[var(--z-raised)] m-0 mt-4 text-ink"
        style={SERIF_HERO}
        initial={reduced ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={rise(BEAT.title)}
      >
        Arden
      </motion.h1>
      <motion.p
        className="relative z-[var(--z-raised)] m-0 mt-2.5 max-w-xs text-body text-muted"
        initial={reduced ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={rise(BEAT.subtitle)}
      >
        Your local-first workspace for Mac.
      </motion.p>
      <motion.div
        className="relative z-[var(--z-raised)] mt-7"
        initial={reduced ? false : { opacity: 0, y: 6 }}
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

function StepSlide({
  direction,
  children
}: {
  readonly direction: 1 | -1;
  readonly children: ReactNode;
}): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  return (
    <motion.div
      custom={{ direction, reduced }}
      variants={STEP_VARIANTS}
      initial="enter"
      animate="center"
      exit="exit"
      inert={!present}
      className={`flex h-full flex-col px-7 pb-4 pt-6 ${present ? "" : "pointer-events-none"}`}
    >
      {children}
    </motion.div>
  );
}

function modelSummary(
  chatGptConnected: boolean,
  servers: ReadonlyArray<ChatModelEndpoint>
): { readonly hasModel: boolean; readonly label: string } {
  if (chatGptConnected) return { hasModel: true, label: "ChatGPT" };
  const working = servers.find((server) => serverHealth(server) === "works");
  if (working !== undefined) return { hasModel: true, label: working.group };
  return { hasModel: false, label: "Required" };
}

function permissionsSummary(
  modeLabel: string,
  snapshot: SystemPermissionSnapshot | undefined
): string {
  if (snapshot === undefined) return modeLabel;
  const needsRestart = ONBOARDING_PERMISSIONS.some(
    (perm) =>
      perm.reopenId !== undefined &&
      snapshot.reopen.includes(perm.reopenId) &&
      snapshot.permissions.find((entry) => entry.id === perm.id)?.status === "denied"
  );
  if (needsRestart) return "Restart needed";
  const granted = ONBOARDING_PERMISSIONS.filter(
    (perm) => snapshot.permissions.find((entry) => entry.id === perm.id)?.status === "granted"
  ).length;
  return granted > 0 ? `${modeLabel} · ${granted} allowed` : modeLabel;
}

function connectionsSummary(data: OnboardingConnectionsData | undefined): string {
  if (data === undefined) return "Optional";
  const added = ONBOARDING_CONNECTIONS.filter((item) => isOnboardingConnectionAdded(item, data));
  if (added.length === 0) return "Optional";
  if (added.length <= 2) return added.map((item) => item.label).join(", ");
  return `${added.length} added`;
}

export function FirstRun({ step }: { readonly step: FirstRunStep }): React.JSX.Element {
  const connected = useStore((s) => s.connected);
  const setPref = useStore((s) => s.setPref);
  const asideChord = useStore((s) => s.prefs.asideChord);
  const theme = useStore((s) => s.prefs.theme);
  const accent = useStore((s) => s.prefs.accent);
  const codex = useCodexAccount();
  const endpoints = useModelEndpoints();
  const approval = useDefaultApprovalMode();
  const permBridge = permissionsBridge();
  const [permSnapshot, setPermSnapshot] = useState<SystemPermissionSnapshot>();
  const permMutation = useMutationState();
  const [openAtLogin, setOpenAtLogin] = useState<boolean>();
  const [relayOverride, setRelayOverride] = useState<RelayStatus>();
  const [editingService, setEditingService] = useState<ChatEndpointService | null>(null);
  const [savingServer, setSavingServer] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [oauthPollingUntil, setOauthPollingUntil] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const rootRef = useRef<HTMLDivElement>(null);
  const scopeId = useId();
  const reduced = useReduced();

  const retryEndpoints = useLatest(() => {
    if (endpoints.state.kind !== LOAD_PHASE.ready) endpoints.retry();
  });
  useSubscription(() => {
    if (connected) retryEndpoints.current();
  }, [connected, retryEndpoints]);

  const relayQuery = useQuery(
    {
      queryKey: ["onboarding-relay"],
      queryFn: getRelayStatusApi,
      enabled: connected
    },
    queryClient
  );
  const relayStatus = relayOverride ?? relayQuery.data;

  const connectionsQuery = useQuery(
    {
      queryKey: ["onboarding-connections"],
      queryFn: readOnboardingConnections,
      enabled: connected,
      refetchInterval: () => (Date.now() < oauthPollingUntil ? 2_000 : false)
    },
    queryClient
  );

  const refreshConnections = useLatest(() => {
    if (!connected || !isWindowPresented()) return;
    void connectionsQuery.refetch();
  });
  useEventListener(window, "focus", () => refreshConnections.current());
  useSubscription(
    () => subscribeWindowPresentation(() => refreshConnections.current()),
    [refreshConnections]
  );

  useOnMount(() => {
    let live = true;
    void appBridge()
      .openAtLogin()
      .then((value) => {
        if (live) setOpenAtLogin(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  });

  useSubscription(() => {
    if (!permBridge) return;
    let active = true;
    const update = (value: unknown) => {
      if (!active) return;
      try {
        setPermSnapshot(parseSystemPermissions(value));
      } catch {
        return;
      }
    };
    const unsubscribe = permBridge.onChanged(update);
    void permBridge
      .status()
      .then(update)
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [permBridge]);

  const servers = endpoints.state.kind === LOAD_PHASE.ready ? endpoints.state.value.chat : [];
  const chatGptConnected = codex.status?.state === "connected";
  const model = modelSummary(chatGptConnected, servers);
  const activeStep: SetupStep = step === "intro" ? "model" : step;
  const spec = STEP_BY_ID[activeStep];
  const isLast = activeStep === "appearance";
  const nextDisabled = (activeStep === "model" || isLast) && !model.hasModel;

  const moveStep = (next: FirstRunStep) => {
    if (restarting) return;
    setEditingService(null);
    setSavingServer(false);
    if (next !== "intro" && step !== "intro") {
      setDirection(STEP_INDEX[next] >= STEP_INDEX[step] ? 1 : -1);
    } else {
      setDirection(1);
    }
    setPref("onboarding", next);
    rootRef.current?.focus({ preventScroll: true });
  };

  const goBack = () => {
    if (restarting || savingServer) return;
    if (step === "model" && editingService !== null) {
      setEditingService(null);
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    if (step === "intro") return;
    const idx = STEP_INDEX[step];
    if (idx === 0) {
      moveStep("intro");
      return;
    }
    const prev = SETUP_STEPS[idx - 1];
    if (prev !== undefined) moveStep(prev.id);
  };

  const goNext = () => {
    if (restarting) return;
    if (step === "intro") {
      moveStep("model");
      return;
    }
    const idx = STEP_INDEX[step];
    const next = SETUP_STEPS[idx + 1];
    if (next === undefined) {
      if (!model.hasModel) {
        moveStep("model");
        return;
      }
      setPref("onboarding", "kickoff");
      return;
    }
    moveStep(next.id);
  };

  useEventListener(window, "keydown", (event) => {
    if (event.defaultPrevented || event.repeat || step === "intro" || restarting || savingServer)
      return;
    if (isEditableTarget(event.target)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      goBack();
    }
  });

  const handleGuidePermission = (id: SystemPermissionId) => {
    if (!permBridge || restarting) return;
    void permMutation.run(async () => {
      const next = await permBridge.guide(id);
      setPermSnapshot(parseSystemPermissions(next));
    });
  };

  const handleRestart = () => {
    if (!permBridge || restarting) return;
    setRestarting(true);
    setPref("onboarding", "permissions");
    void permMutation
      .run(async () => {
        await permBridge.reopen();
      })
      .catch(() => {
        setRestarting(false);
      });
  };

  const handleServerSaved = () => {
    void endpoints.apply(getModelEndpointsApi).catch(endpoints.retry);
    void fetchServerConfig();
    setSavingServer(false);
    if (step === "model" && editingService !== null && !restarting) {
      setEditingService(null);
      moveStep("mac");
    }
  };

  const announcement =
    step === "intro" ? "Welcome to Arden" : `Step ${STEP_INDEX[activeStep] + 1}: ${spec.heading}`;

  const summaries: Record<SetupStep, string> = {
    model: model.label,
    mac: openAtLogin
      ? `At login · ${ASIDE_CHORD_LABEL[asideChord]}`
      : `Aside ${ASIDE_CHORD_LABEL[asideChord]}`,
    permissions: permissionsSummary(approvalModeOf(approval.mode ?? "safe").label, permSnapshot),
    connections: connectionsSummary(connectionsQuery.data),
    appearance: `${THEME_LABEL[theme]} · ${ACCENT_PALETTES.find((entry) => entry.id === accent)?.name ?? "Slate"}`
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      aria-label={announcement}
      className="relative h-screen w-screen overflow-hidden bg-[var(--shell-bg)] outline-none select-none"
    >
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      <div className="window-drag-region" aria-hidden />
      <AnimatePresence initial={false}>
        {step === "intro" ? (
          <IntroView key="intro" onStart={() => moveStep("model")} />
        ) : (
          <motion.div
            key="setup"
            className="absolute inset-0 flex"
            initial={reduced ? false : { opacity: 0, scale: 1.006 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{
              opacity: 0,
              scale: reduced ? 1 : 0.99,
              transition: reduced ? INSTANT : STAGE_EXIT
            }}
            transition={reduced ? INSTANT : STAGE_ENTER}
          >
            <aside
              className="relative flex h-full shrink-0 flex-col px-2.5 pb-4 pt-12"
              style={RAIL_SURFACE}
            >
              <EdgeScroll look="navigation" className="min-h-0 flex-1 py-0">
                <nav aria-label="Setup steps" className="flex flex-col gap-0.5">
                  {SETUP_STEPS.map((item, index) => {
                    const active = item.id === activeStep;
                    const done =
                      !active &&
                      (item.id === "model"
                        ? model.hasModel
                        : STEP_INDEX[item.id] < STEP_INDEX[activeStep]);
                    return (
                      <BareButton
                        key={item.id}
                        disabled={restarting}
                        aria-current={active ? "step" : undefined}
                        onClick={() => moveStep(item.id)}
                        className="relative flex items-center gap-2.5 rounded-control px-2.5 py-2 text-left transition-colors hover:bg-[var(--state-hover-bg)]"
                      >
                        {active && (
                          <motion.span
                            layoutId={`first-run-rail-${scopeId}`}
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
                            {summaries[item.id]}
                          </div>
                        </div>
                      </BareButton>
                    );
                  })}
                </nav>
              </EdgeScroll>

              <div className="mt-auto flex items-center gap-1.5 px-2.5 pt-3 text-metadata text-muted">
                <ShieldCheck size={ICON.XS} className="shrink-0" />
                <span>Stored on this Mac</span>
              </div>
            </aside>

            <div className="relative isolate my-[var(--stage-inset)] mr-[var(--stage-inset)] flex min-w-0 flex-1 flex-col overflow-hidden rounded-stage bg-bg shadow-[var(--stage-shadow)]">
              <StageGrain centered={false} dimmed />

              <div className="relative z-[var(--z-raised)] flex-1 overflow-hidden">
                <AnimatePresence mode="wait" initial={false} custom={{ direction, reduced }}>
                  <StepSlide key={activeStep} direction={direction}>
                    <div className="mb-4 shrink-0">
                      <h2 className="m-0 text-ink" style={SERIF_STEP}>
                        {spec.heading}
                      </h2>
                      <p className="m-0 mt-1 text-label text-muted">{spec.subtitle}</p>
                    </div>

                    <EdgeScroll look="peek" className="pr-1">
                      {activeStep === "model" && (
                        <ModelStep
                          codex={codex}
                          servers={servers}
                          editingService={editingService}
                          onPickService={setEditingService}
                          onCancelEdit={() => {
                            setSavingServer(false);
                            setEditingService(null);
                          }}
                          onSavingChange={setSavingServer}
                          onSavedServer={handleServerSaved}
                        />
                      )}
                      {activeStep === "mac" && (
                        <MacStep
                          openAtLogin={openAtLogin}
                          relayStatus={relayStatus}
                          onOpenAtLoginChange={setOpenAtLogin}
                          onRelayStatusChange={setRelayOverride}
                        />
                      )}
                      {activeStep === "permissions" && (
                        <PermissionsStep
                          snapshot={permSnapshot}
                          busy={permMutation.busy || restarting}
                          onGuide={handleGuidePermission}
                          onRestart={handleRestart}
                        />
                      )}
                      {activeStep === "connections" && (
                        <ConnectionsStep
                          data={connectionsQuery.data}
                          onPendingOAuth={() => setOauthPollingUntil(Date.now() + 30_000)}
                          onRefresh={async () => {
                            await connectionsQuery.refetch();
                          }}
                        />
                      )}
                      {activeStep === "appearance" && <AppearanceStep />}
                    </EdgeScroll>
                  </StepSlide>
                </AnimatePresence>
              </div>

              <footer className="relative z-[var(--z-raised)] flex h-14 shrink-0 items-center justify-between border-t border-line px-7">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={restarting || savingServer}
                  leadingIcon={ChevronLeft}
                  onClick={goBack}
                >
                  Back
                </Button>
                <div className="flex items-center gap-2">
                  {spec.optional && !isLast && (
                    <Button variant="ghost" size="sm" disabled={restarting} onClick={goNext}>
                      Skip
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    size="md"
                    disabled={nextDisabled || restarting}
                    onClick={goNext}
                  >
                    {isLast ? "Open Arden" : "Continue"}
                  </Button>
                </div>
              </footer>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
