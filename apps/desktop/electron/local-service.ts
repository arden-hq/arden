import path from "node:path";
import type { IpcMain, utilityProcess as UtilityProcess } from "electron";
import { parseApiResponseBody } from "./api-response.cjs";
import { STATUS_STATE, type CodexAuth } from "./codex-auth.ts";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import {
  apiHeaders,
  apiNetworkErrorResponse,
  normalizeApiRequest,
  serviceUnavailableResponse,
  serviceUrl
} from "./local-service-transport.ts";
import {
  SERVER_STATUS,
  type BrowserBrokerRequest,
  type CredentialBrokerRequest,
  type ServerState
} from "./server-supervisor-config.ts";
import type { createServerSupervisor } from "./server-supervisor.ts";
import type { createServiceLifecycle } from "./service-lifecycle.cjs";
import { errorMessage } from "./unknown.cjs";

export function serviceResources({
  packaged,
  resourcesPath,
  appRoot
}: {
  packaged: boolean;
  resourcesPath: string;
  appRoot: string;
}): { modulePath: string } {
  return packaged
    ? { modulePath: path.join(resourcesPath, "server", "daemon.mjs") }
    : { modulePath: path.join(appRoot, "dist/server/daemon.mjs") };
}

interface LocalApiResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly contentType: string;
  readonly data: unknown;
  readonly text: string;
}

export interface LocalService {
  readonly start: (options: {
    dataRootPath: string;
    codexAuth: CodexAuth;
    credentialVault: unknown;
    googleOAuthClient: unknown;
    browserBroker: (request: BrowserBrokerRequest) => unknown;
  }) => void;
  readonly restart: () => Promise<void>;
  readonly credentialChanged: () => Promise<unknown>;
  readonly systemSleep: (asleep: boolean) => void;
  readonly request: (requestInput: unknown) => Promise<LocalApiResponse>;
  readonly activeRuns: () => Promise<number | undefined>;
  readonly registerIpc: (
    ipcMain: IpcMain,
    trust: TrustPolicies<typeof ipc.service>,
    host: { version: string; system: () => string; openDownload: () => Promise<void> }
  ) => void;
  readonly state: () => Readonly<ServerState> | undefined;
  readonly stop: (reason?: "quit" | "restart") => Promise<void>;
}

export function createLocalService({
  createSupervisor,
  utilityProcess,
  fetch: fetchImpl,
  version,
  rendererOrigin,
  resources,
  lifecycle,
  onStateChange,
  onProviderChange,
  onKeepAwake = () => {},
  onLoginPath = () => {},
  onStartupPhase = () => {}
}: {
  createSupervisor: typeof createServerSupervisor;
  utilityProcess: Pick<typeof UtilityProcess, "fork">;
  fetch: (input: URL, init: RequestInit) => Promise<Response>;
  version: string;
  rendererOrigin: string | null;
  resources: { modulePath: string };
  lifecycle: ReturnType<typeof createServiceLifecycle>;
  onStateChange: (state: Readonly<ServerState>) => void;
  onProviderChange: () => void;
  onKeepAwake?: (hold: boolean) => void;
  onLoginPath?: (loginPath: string) => void;
  onStartupPhase?: (startup: { phase: string; launchedAtMs: number; elapsedMs: number }) => void;
}): LocalService {
  let supervisor: ReturnType<typeof createServerSupervisor> | null = null;

  const connection = () => supervisor?.getConnection() ?? null;

  async function request(requestInput: unknown): Promise<LocalApiResponse> {
    const normalized = normalizeApiRequest(requestInput);
    const current = connection();
    if (!current) return serviceUnavailableResponse(supervisor?.getState());
    const controller = new AbortController();
    const timeoutId =
      normalized.timeout > 0 ? setTimeout(() => controller.abort(), normalized.timeout) : null;

    try {
      const response = await fetchImpl(serviceUrl(current, normalized.path), {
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

  const restart = (): Promise<void> => supervisor?.restart() ?? Promise.resolve();
  const credentialChanged = (): Promise<unknown> =>
    supervisor?.credentialChanged() ?? Promise.resolve(null);

  function start({
    dataRootPath,
    codexAuth,
    credentialVault,
    googleOAuthClient,
    browserBroker
  }: {
    dataRootPath: string;
    codexAuth: CodexAuth;
    credentialVault: unknown;
    googleOAuthClient: unknown;
    browserBroker: (request: BrowserBrokerRequest) => unknown;
  }): void {
    const credentialBroker = async (credentialRequest: CredentialBrokerRequest) => {
      try {
        return (await codexAuth.getCredential(credentialRequest)) ?? null;
      } catch (error) {
        const status = await codexAuth.status().catch(() => null);
        if (
          status?.state === STATUS_STATE.disconnected &&
          supervisor?.getState().status === SERVER_STATUS.ready
        ) {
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
        if (state.status === SERVER_STATUS.failed && state.detail) {
          console.error(`[arden server] ${state.detail}`);
        }
      }
    });
    void supervisor.start().catch((error) => {
      console.error(`[arden server] unavailable: ${errorMessage(error)}`);
    });
  }

  async function activeRuns(): Promise<number | undefined> {
    if (supervisor?.getState().status === SERVER_STATUS.stopped) return 0;
    const response = await request({ path: "/chat/runs/status", method: "GET", timeout: 2_000 });
    if (!response.ok) return undefined;
    const { chatDecoders } = await import("@arden-hq/protocol/chat");
    return chatDecoders.runsStatus(response.data).activeRuns.length;
  }

  function registerIpc(
    ipcMain: IpcMain,
    trust: TrustPolicies<typeof ipc.service>,
    host: { version: string; system: () => string; openDownload: () => Promise<void> }
  ): void {
    defineHandlers(
      ipcMain,
      ipc.service,
      {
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
    systemSleep: (asleep) => {
      try {
        supervisor?.systemSleep(asleep);
      } catch {}
    },
    request,
    activeRuns,
    registerIpc,
    state: () => supervisor?.getState(),
    stop: (reason) => Promise.resolve(supervisor?.stop({ reason }))
  };
}
