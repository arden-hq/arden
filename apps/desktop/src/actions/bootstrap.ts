import { measureAsyncPhase } from "@/lib/dom/mainThreadPerformance";
import { startHomePresence } from "./homePresence";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { serviceBridge } from "@/lib/desktop/bridge";
import { fetchSpacesOverview, refreshSpaceRecords } from "@/actions/spaces/records";
import { prefetchSpacesWhenIdle } from "@/actions/prefetch";
import { checkHealth } from "@/api/core";
import { setDefaultApprovalMode } from "@/api/permissions";
import { legacyApprovalMode, persistPrefs } from "@/stores/prefs";
import { getState } from "@/stores";
import { fetchAutomations } from "@/actions/automations";
import { recoverPendingSteers } from "@/actions/messages";
import { refreshSessions } from "@/actions/sessions";
import { restoreReloadPlace } from "@/actions/navigation";
import { fetchSkills } from "@/actions/skills";
import { fetchServerConfig } from "@/actions/server";
import { readToolCatalog } from "@/domain/tool-display";
import { sessionPages } from "@/stores/session-pages";
import { holdServerRead, noteServerChanged } from "@/lib/data/serverBoot";
import { userErrorText } from "@/lib/format/userErrorText";

const SERVER_CONNECTION_POLL_MS = 3_000;
let stopPreviousPresence: (() => void) | null = null;
let stopWatchingProvider: (() => void) | null = null;
let stopConnectionPoll: (() => void) | null = null;
let refreshInFlight: Promise<void> | null = null;

async function runRefresh(): Promise<void> {
  const s = getState();
  void fetchSpacesOverview().then((loaded) => {
    if (loaded) prefetchSpacesWhenIdle();
  });
  void refreshSpaceRecords().catch((error: unknown) =>
    console.warn("[arden] space list unavailable", error)
  );
  try {
    const health = await checkHealth();
    if (!health.ok) throw new Error(health.error ?? "Arden isn’t answering right now.");
    s.setError(null);
    s.setConnected(true);
  } catch (error) {
    s.setConnected(false);
    s.setError(userErrorText(error));
  }
}

async function carryLegacyApprovalMode(): Promise<void> {
  const mode = legacyApprovalMode();
  if (mode === undefined) return;
  try {
    await setDefaultApprovalMode(mode);
    persistPrefs(getState().prefs, { handedOver: true });
  } catch (error: unknown) {
    console.warn("[arden] default approval mode not handed over", error);
  }
}

function refresh(): Promise<void> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = runRefresh()
    .then(async () => {
      if (!getState().connected) return;
      await carryLegacyApprovalMode();
      await recoverPendingSteers();
    })
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

async function pollServerConnectionOnce(refreshFn: () => Promise<void> = refresh): Promise<void> {
  if (getState().connected) return;
  await refreshFn();
}

export function startServerConnectionPolling(intervalMs = SERVER_CONNECTION_POLL_MS): () => void {
  stopPreviousPresence?.();
  const stopPresence = startHomePresence();
  stopPreviousPresence = stopPresence;
  stopConnectionPoll?.();
  stopConnectionPoll = startVisiblePoll({
    run: () => void pollServerConnectionOnce(),
    everyMs: intervalMs,
    runNow: false
  });
  return () => {
    stopPresence();
    if (stopPreviousPresence === stopPresence) stopPreviousPresence = null;
    stopConnectionPoll?.();
    stopConnectionPoll = null;
  };
}

export async function bootstrap(): Promise<void> {
  const startedAt = performance.now();
  await measureAsyncPhase("boot:service-ready", () => serviceBridge().ready());
  const serviceReadyAt = performance.now();
  void restoreReloadPlace();
  void Promise.all([refreshSessions({ agentRoster: "background" }), sessionPages.refreshObserved()])
    .then(() => {
      console.info("[arden] initial chats", {
        readyMs: Math.round(performance.now() - serviceReadyAt)
      });
    })
    .catch((error: unknown) => console.warn("[arden] initial chats unavailable", error));
  for (const read of [fetchServerConfig, fetchSkills, fetchAutomations, readToolCatalog])
    holdServerRead(read);
  stopWatchingProvider?.();
  stopWatchingProvider = serviceBridge().onProviderChange(noteServerChanged);
  await measureAsyncPhase("boot:refresh", refresh);
  const refreshedAt = performance.now();
  console.info("[arden] boot", {
    serviceReadyMs: Math.round(serviceReadyAt - startedAt),
    refreshMs: Math.round(refreshedAt - serviceReadyAt),
    connected: getState().connected
  });
}
