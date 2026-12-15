import { useId, useRef, useState, type ReactNode } from "react";
import type { AppleApp, AppleAppsStateWire } from "@arden-hq/protocol/apple-apps";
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
import { getAppleAppsState, mergeAppleAppModeState } from "@/api/appleApps";
import { listGoogleAccounts } from "@/api/google";
import { listMcpPresets, listMcpServers } from "@/api/mcp";
import { getModelEndpointsApi } from "@/api/modelEndpoints";
import { getRelayStatusApi, type RelayStatus } from "@/api/relay";
import { ArdenMark } from "@/components/brand/ArdenMark";
import { Check, ChevronLeft } from "@/components/icons";
import { BareButton, Button } from "@/components/ui/Button";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { StageGrain } from "@/components/workspace/StageGrain";
import { approvalModeOf } from "@/domain/approval/approvalModes";
import { useCodexAccount } from "@/hooks/useCodexAccount";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";
import { useModelEndpoints } from "@/hooks/useModelReads";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { queryClient } from "@/lib/data/queryClient";
import { appBridge, permissionsBridge } from "@/lib/desktop/bridge";
import {
  parseSystemPermissions,
  type GuardedFolderId,
  type SystemPermissionId,
  type SystemPermissionSnapshot
} from "@/lib/desktop/systemPermissions";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { userErrorText } from "@/lib/format/userErrorText";
import { serverHealth } from "@/lib/models/modelServers";
import { useEventListener } from "@/lib/react/useEventListener";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import type { OnboardingStep } from "@/stores/pref-types";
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
  activeAppleAppCount,
  connectedExternalLabels,
  ONBOARDING_PERMISSIONS,
  type OnboardingConnectionsData
} from "./firstRunCatalog";
import { ConnectionsStep } from "./FirstRunConnectionsStep";
import { AccessStep, ModelStep } from "./FirstRunSteps";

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
    subtitle: "Sign in with ChatGPT or add an API key or local server.",
    optional: false
  },
  access: {
    id: "access",
    railLabel: "Access & Mac",
    heading: "Access and this Mac",
    subtitle: "Choose when Arden asks first, macOS permissions, and startup behavior.",
    optional: true
  },
  connections: {
    id: "connections",
    railLabel: "Connections",
    heading: "Connect your tools",
    subtitle: "Configure Apple apps or sign in to services directly.",
    optional: true
  }
};

const SETUP_STEPS: readonly StepSpec[] = [
  STEP_BY_ID.model,
  STEP_BY_ID.access,
  STEP_BY_ID.connections
];

const STEP_INDEX: Record<SetupStep, number> = {
  model: 0,
  access: 1,
  connections: 2
};

const CONNECTIONS_QUERY_KEY = ["onboarding-connections"] as const;

function settledValue<T>(result: PromiseSettledResult<T>): T | undefined {
  return result.status === "fulfilled" ? result.value : undefined;
}

function settledReason(result: PromiseSettledResult<unknown>): string | undefined {
  return result.status === "rejected" ? userErrorText(result.reason) : undefined;
}

async function readOnboardingConnections(): Promise<OnboardingConnectionsData> {
  const [apple, google, presets, servers] = await Promise.allSettled([
    getAppleAppsState(),
    listGoogleAccounts(),
    listMcpPresets(),
    listMcpServers()
  ]);
  return {
    apple: settledValue(apple),
    appleError: settledReason(apple),
    google: settledValue(google),
    googleError: settledReason(google),
    presets: settledValue(presets),
    servers: settledValue(servers),
    mcpError: settledReason(presets) ?? settledReason(servers)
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
        className="relative z-[var(--z-raised)] m-0 mt-2 max-w-sm text-label text-muted"
        initial={reduced ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={rise(BEAT.title)}
      >
        Your teammate across Spaces, Tasks, and Automations.
      </motion.p>
      <motion.div
        className="relative z-[var(--z-raised)] mt-7"
        initial={reduced ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={rise(BEAT.title)}
      >
        <Button variant="primary" size="lg" className="px-6" onClick={onStart}>
          Set up Arden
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

function accessSummary(
  modeLabel: string,
  snapshot: SystemPermissionSnapshot | undefined
): { readonly label: string; readonly granted: number; readonly needsRestart: boolean } {
  if (snapshot === undefined) return { label: modeLabel, granted: 0, needsRestart: false };
  const needsRestart = ONBOARDING_PERMISSIONS.some(
    (perm) =>
      perm.reopenId !== undefined &&
      snapshot.reopen.includes(perm.reopenId) &&
      snapshot.permissions.find((entry) => entry.id === perm.id)?.status === "denied"
  );
  const grantedPerms = ONBOARDING_PERMISSIONS.filter(
    (perm) => snapshot.permissions.find((entry) => entry.id === perm.id)?.status === "granted"
  ).length;
  const fullDisk =
    snapshot.permissions.find((entry) => entry.id === "fullDiskAccess")?.status === "granted";
  const grantedFolders = fullDisk
    ? 0
    : snapshot.folders.filter((folder) => folder.status === "granted").length;
  const granted = grantedPerms + grantedFolders;
  if (needsRestart) return { label: "Restart needed", granted, needsRestart: true };
  return {
    label: granted > 0 ? `${modeLabel}, ${granted} allowed` : modeLabel,
    granted,
    needsRestart: false
  };
}

function connectionsSummary(
  data: OnboardingConnectionsData | undefined,
  appleTouched: boolean
): {
  readonly label: string;
  readonly done: boolean;
} {
  const external = connectedExternalLabels(data);
  if (external.length > 0) {
    const label = external.length <= 2 ? external.join(", ") : `${external.length} added`;
    return { label, done: true };
  }
  const appleOn = activeAppleAppCount(data);
  if (appleTouched) {
    return {
      label: appleOn > 0 ? `${appleOn} Apple apps` : "Apple apps off",
      done: true
    };
  }
  return { label: "Optional", done: false };
}

export function FirstRun({ step }: { readonly step: FirstRunStep }): React.JSX.Element {
  const connected = useStore((s) => s.connected);
  const setPref = useStore((s) => s.setPref);
  const codex = useCodexAccount();
  const endpoints = useModelEndpoints();
  const approval = useDefaultApprovalMode();
  const permBridge = permissionsBridge();
  const [permSnapshot, setPermSnapshot] = useState<SystemPermissionSnapshot>();
  const permMutation = useMutationState();
  const [openAtLogin, setOpenAtLogin] = useState<boolean>();
  const [relayOverride, setRelayOverride] = useState<RelayStatus>();
  const [appleTouched, setAppleTouched] = useState(false);
  const [editingService, setEditingService] = useState<ChatEndpointService | null>(null);
  const [savingServer, setSavingServer] = useState(false);
  const [finishing, setFinishing] = useState(false);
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
      queryKey: CONNECTIONS_QUERY_KEY,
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
  const access = accessSummary(approvalModeOf(approval.mode ?? "safe").label, permSnapshot);
  const connections = connectionsSummary(connectionsQuery.data, appleTouched);
  const activeStep: SetupStep = step === "intro" ? "model" : step;
  const spec = STEP_BY_ID[activeStep];
  const nextStep = SETUP_STEPS[STEP_INDEX[activeStep] + 1];
  const isLast = nextStep === undefined;
  const nextDisabled = (activeStep === "model" || isLast) && !model.hasModel;
  const navLocked = restarting || savingServer || finishing;

  const moveStep = (next: FirstRunStep) => {
    if (navLocked) return;
    setEditingService(null);
    if (next !== "intro" && step !== "intro") {
      setDirection(STEP_INDEX[next] >= STEP_INDEX[step] ? 1 : -1);
    } else {
      setDirection(1);
    }
    setPref("onboarding", next);
    rootRef.current?.focus({ preventScroll: true });
  };

  const goBack = () => {
    if (navLocked) return;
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
    if (navLocked) return;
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
      setFinishing(true);
      void approval.flush().then((saved) => {
        setFinishing(false);
        if (!saved) {
          setDirection(-1);
          setPref("onboarding", "access");
          return;
        }
        setPref("onboarding", "kickoff");
      });
      return;
    }
    moveStep(next.id);
  };

  useEventListener(window, "keydown", (event) => {
    if (event.defaultPrevented || event.repeat || step === "intro" || navLocked) return;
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

  const handleAskFolder = (id: GuardedFolderId) => {
    if (!permBridge || restarting) return;
    void permMutation.run(async () => {
      const next = await permBridge.ask(id);
      setPermSnapshot(parseSystemPermissions(next));
    });
  };

  const handleRestart = () => {
    if (!permBridge || restarting) return;
    setRestarting(true);
    setPref("onboarding", "access");
    void permMutation
      .run(async () => {
        await permBridge.reopen();
      })
      .then((ok) => {
        if (!ok) setRestarting(false);
      });
  };

  const handleServerSaved = () => {
    void endpoints.apply(getModelEndpointsApi).catch(endpoints.retry);
    void fetchServerConfig();
    setSavingServer(false);
    setEditingService(null);
  };

  const handleAppleAppUpdated = (app: AppleApp, next: AppleAppsStateWire) => {
    setAppleTouched(true);
    queryClient.setQueryData<OnboardingConnectionsData>(CONNECTIONS_QUERY_KEY, (current) =>
      current === undefined
        ? current
        : {
            ...current,
            apple: mergeAppleAppModeState(current.apple, app, next),
            appleError: undefined
          }
    );
  };

  const announcement =
    step === "intro" ? "Welcome to Arden" : `Step ${STEP_INDEX[activeStep] + 1}: ${spec.heading}`;

  const summaries: Record<SetupStep, string> = {
    model: model.label,
    access: access.label,
    connections: connections.label
  };

  const stepDone: Record<SetupStep, boolean> = {
    model: model.hasModel,
    access: access.granted > 0 && !access.needsRestart,
    connections: connections.done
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
                    const done = !active && stepDone[item.id];
                    return (
                      <BareButton
                        key={item.id}
                        disabled={navLocked}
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
                      {spec.subtitle !== "" && (
                        <p className="m-0 mt-1 text-label text-muted">{spec.subtitle}</p>
                      )}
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
                      {activeStep === "access" && (
                        <AccessStep
                          approval={approval}
                          snapshot={permSnapshot}
                          busy={permMutation.busy || restarting}
                          error={permMutation.error}
                          openAtLogin={openAtLogin}
                          relayStatus={relayStatus}
                          onGuide={handleGuidePermission}
                          onAskFolder={handleAskFolder}
                          onRestart={handleRestart}
                          onOpenAtLoginChange={setOpenAtLogin}
                          onRelayStatusChange={setRelayOverride}
                        />
                      )}
                      {activeStep === "connections" && (
                        <ConnectionsStep
                          data={connectionsQuery.data}
                          loading={connectionsQuery.isFetching}
                          onPendingOAuth={() => setOauthPollingUntil(Date.now() + 30_000)}
                          onAppleAppUpdated={handleAppleAppUpdated}
                          onRefresh={async () => {
                            await connectionsQuery.refetch();
                          }}
                        />
                      )}
                    </EdgeScroll>
                  </StepSlide>
                </AnimatePresence>
              </div>

              <footer className="relative z-[var(--z-raised)] flex h-14 shrink-0 items-center justify-between border-t border-line px-7">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={navLocked}
                  leadingIcon={ChevronLeft}
                  onClick={goBack}
                >
                  Back
                </Button>
                <div className="flex items-center gap-3">
                  {nextDisabled && (
                    <span className="text-metadata text-muted">Connect a model first</span>
                  )}
                  <Button
                    variant="primary"
                    size="md"
                    busy={finishing || approval.saving}
                    disabled={nextDisabled || navLocked}
                    onClick={goNext}
                  >
                    {nextStep === undefined ? "Open Arden" : `Next: ${nextStep.railLabel}`}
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
