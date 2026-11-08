const path = require("node:path");
const { parseApiResponseBody } = require("./api-response.cjs");
const { errorMessage } = require("./unknown.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const {
  apiHeaders,
  apiNetworkErrorResponse,
  normalizeApiRequest,
  serviceUnavailableResponse,
  serviceUrl
} = require("./local-service-transport.cjs");

/** @param {{ packaged: boolean, resourcesPath: string, appRoot: string }} install */
function serviceResources({ packaged, resourcesPath, appRoot }) {
  return packaged
    ? { modulePath: path.join(resourcesPath, "server", "daemon.mjs") }
    : { modulePath: path.join(appRoot, "dist/server/daemon.mjs") };
}

/**
 * @param {{
 *   createSupervisor: typeof import("./server-supervisor.cjs").createServerSupervisor,
 *   utilityProcess: Pick<typeof import("electron").utilityProcess, "fork">,
 *   fetch: (input: URL, init: RequestInit) => Promise<Response>,
 *   version: string,
 *   rendererOrigin: string | null,
 *   resources: { modulePath: string },
 *   lifecycle: ReturnType<typeof import("./service-lifecycle.cjs").createServiceLifecycle>,
 *   onStateChange: (state: Readonly<import("./server-supervisor.cjs").ServerState>) => void,
 *   onProviderChange: () => void,
 *   onKeepAwake?: (hold: boolean) => void,
 *   onLoginPath?: (path: string) => void,
 *   onStartupPhase?: (startup: { phase: string, launchedAtMs: number, elapsedMs: number }) => void,
 * }} options
 */
function createLocalService({
  createSupervisor,
  utilityProcess,
  fetch,
  version,
  rendererOrigin,
  resources,
  lifecycle,
  onStateChange,
  onProviderChange,
  onKeepAwake = () => {},
  onLoginPath = () => {},
  onStartupPhase = () => {}
}) {
  /** @type {ReturnType<typeof import("./server-supervisor.cjs").createServerSupervisor> | null} */
  let supervisor = null;

  function connection() {
    return supervisor?.getConnection() ?? null;
  }

  /** @param {unknown} requestInput */
  async function request(requestInput) {
    const normalized = normalizeApiRequest(requestInput);
    const current = connection();
    if (!current) return serviceUnavailableResponse(supervisor?.getState());
    const controller = new AbortController();
    const timeoutId =
      normalized.timeout > 0 ? setTimeout(() => controller.abort(), normalized.timeout) : null;

    try {
      const response = await fetch(serviceUrl(current, normalized.path), {
        method: normalized.method,
        headers: apiHeaders(current, normalized.body),
        body: normalized.body,
        redirect: "error",
        signal: controller.signal
      });
      const contentType = response.headers.get("content-type") ?? "";
      const text = await response.text();
      const { data } = parseApiResponseBody(contentType, text);
      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        contentType,
        data,
        text: response.ok ? "" : text
      };
    } catch (error) {
      return apiNetworkErrorResponse(error, normalized);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  function restart() {
    return supervisor?.restart() ?? Promise.resolve();
  }

  function credentialChanged() {
    return supervisor?.credentialChanged() ?? Promise.resolve(null);
  }

  /**
   * @param {{
   *   dataRootPath: string,
   *   codexAuth: ReturnType<typeof import("./codex-auth.cjs").createCodexAuth>,
   *   credentialVault: unknown,
   *   googleOAuthClient: unknown,
   *   browserBroker: (request: import("./server-supervisor.cjs").BrowserBrokerRequest) => unknown,
   * }} options
   */
  function start({ dataRootPath, codexAuth, credentialVault, googleOAuthClient, browserBroker }) {
    /** @param {import("./server-supervisor.cjs").CredentialBrokerRequest} credentialRequest */
    const credentialBroker = async (credentialRequest) => {
      try {
        return (await codexAuth.getCredential(credentialRequest)) ?? null;
      } catch (error) {
        const status = await codexAuth.status().catch(() => null);
        if (status?.state === "disconnected" && supervisor?.getState().status === "ready") {
          setImmediate(() => {
            void restart().catch(() => {});
          });
        }
        throw error;
      }
    };
    supervisor = createSupervisor({
      utilityProcess,
      modulePath: resources.modulePath,
      databasePath: path.join(dataRootPath, "arden.db"),
      rendererOrigin,
      logPath: path.join(dataRootPath, "logs", "server.jsonl"),
      version,
      credentialBroker,
      credentialVault,
      googleOAuthClient,
      browserBroker,
      onKeepAwake,
      onLoginPath,
      onStartupPhase,
      onProviderChange: (change) => {
        if (change.ok) {
          onProviderChange();
          return;
        }
        console.error(`[arden server] provider change to ${change.route} failed: ${change.detail}`);
      },
      onStateChange: (state) => {
        lifecycle.observe(state);
        onStateChange(state);
        if (state.status === "failed" && state.detail) {
          console.error(`[arden server] ${state.detail}`);
        }
      }
    });
    void supervisor.start().catch((error) => {
      console.error(`[arden server] unavailable: ${errorMessage(error)}`);
    });
  }

  async function activeRuns() {
    if (supervisor?.getState().status === "stopped") return 0;
    const response = await request({ path: "/chat/runs/status", method: "GET", timeout: 2_000 });
    if (!response.ok) return undefined;
    const { chatDecoders } = await import("@arden-hq/protocol/chat");
    return chatDecoders.runsStatus(response.data).activeRuns.length;
  }

  /**
   * @param {import("electron").IpcMain} ipcMain
   * @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.service>} trust
   * @param {{ version: string, system: () => string, openDownload: () => Promise<void>, processes: (snapshot: import("@arden-hq/protocol/processes").ProcessSnapshot) => Promise<import("@arden-hq/protocol/processes").ProcessSnapshot> }} host
   */
  function registerIpc(ipcMain, trust, host) {
    defineHandlers(
      ipcMain,
      ipc.service,
      {
        processes: async () => {
          const { processDecoders, processRoutes } = await import("@arden-hq/protocol/processes");
          const response = await request({ path: processRoutes.snapshot, timeout: 5000 });
          if (!response.ok) throw new Error("Process metrics are unavailable.");
          return host.processes(processDecoders.snapshot(response.data));
        },
        state: () => lifecycle.getState(),
        restart: async () => {
          try {
            await restart();
            return connection() != null;
          } catch (error) {
            console.error(`[arden server] explicit restart failed: ${errorMessage(error)}`);
            return false;
          }
        },
        access: () => {
          const current = connection();
          if (current == null) {
            return {
              status: "unavailable",
              message: serviceUnavailableResponse(supervisor?.getState()).text
            };
          }
          return { status: "ready", serverUrl: current.serverUrl, capability: current.capability };
        },
        ready: async () => {
          try {
            await supervisor?.start();
            return connection() != null;
          } catch {
            return false;
          }
        },
        about: () => ({ version: host.version, system: host.system() }),
        download: () => host.openDownload()
      },
      trust
    );
  }

  return {
    start,
    restart,
    credentialChanged,
    /** @param {boolean} asleep the Mac is about to sleep (true) or woke (false) */
    systemSleep: (asleep) => {
      try {
        supervisor?.systemSleep(asleep);
      } catch {}
    },
    request,
    activeRuns,
    registerIpc,
    state: () => supervisor?.getState(),
    /** @param {"quit" | "restart"} [reason] what the stop is for, named on each running Chat's line */
    stop: (reason) => Promise.resolve(supervisor?.stop({ reason }))
  };
}

module.exports = { createLocalService, serviceResources };
