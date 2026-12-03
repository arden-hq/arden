import path from "node:path";
import type { IpcMain, utilityProcess as UtilityProcess } from "electron";
import { parseApiResponseBody } from "./api-response.cjs";
import { type CodexAuth } from "./codex-auth.ts";
import type { ComputerCursorSignal } from "./computer-cursor-overlay.ts";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import {
  type BrowserBrokerRequest,
  type CredentialBrokerRequest,
  type ServerState
} from "./server-supervisor-config.ts";
import type { createServerSupervisor } from "./server-supervisor.ts";
import type { createServiceLifecycle } from "./service-lifecycle.cjs";
import { errorMessage, fieldOf } from "./unknown.cjs";

const ALLOWED_METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const FAILURE_TEXT: Readonly<Record<string, string | undefined>> = {
  storage_failed: "Arden couldn't open its local data.",
  data_newer: "A newer Arden last opened this data. Install the newest Arden to open it.",
  schema_convert_failed:
    "Arden couldn't update your data to this version. The update was rolled back, so your data is unchanged. Contact support."
};
const SERVICE_STATE_TEXT: Readonly<Record<string, string | undefined>> = {
  starting: "Arden's local service is starting (it may be updating its data)",
  restarting: "Arden's local service is restarting",
  failed: "Arden's local service could not start"
};

function normalizeApiRequest(input: unknown) {
  const rawMethod = fieldOf(input, "method");
  const method = typeof rawMethod === "string" ? rawMethod.toUpperCase() : "GET";
  if (!ALLOWED_METHODS.has(method)) throw new Error(`Unsupported API method: ${method}`);
  const rawPath = fieldOf(input, "path");
  const requestPath = typeof rawPath === "string" ? rawPath : "";
  if (!requestPath.startsWith("/") || requestPath.startsWith("//") || requestPath.includes("\\"))
    throw new Error("API path must be relative to the local service");
  const body = fieldOf(input, "body");
  const timeout = fieldOf(input, "timeout");
  return {
    method,
    path: requestPath,
    body: typeof body === "string" ? body : undefined,
    timeout: Number.isFinite(timeout) ? Number(timeout) : 30_000
  };
}

function serviceUrl(connection: { serverUrl: string }, requestPath: string): URL {
  const base = new URL(connection.serverUrl);
  const target = new URL(requestPath, base);
  if (target.origin !== base.origin)
    throw new Error("API path must stay on the local service origin");
  return target;
}

const apiHeaders = (connection: { capability: string }, body: string | undefined) => ({
  "x-arden-local-capability": connection.capability,
  ...(body !== undefined ? { "Content-Type": "application/json" } : {})
});

function apiNetworkErrorResponse(error: unknown, request: { method: string; path: string }) {
  const name = fieldOf(error, "name");
  const aborted = name === "AbortError" || name === "TimeoutError";
  return {
    ok: false as const,
    status: aborted ? 504 : 503,
    statusText: aborted ? "Gateway Timeout" : "Service Unavailable",
    contentType: "text/plain",
    data: null,
    text: aborted
      ? `Request timed out for ${request.method} ${request.path}`
      : "Arden's local service is restarting"
  };
}

function serviceUnavailableResponse(
  state: { status: string; reason: string | null } | null | undefined
) {
  const serviceText =
    SERVICE_STATE_TEXT[state?.status ?? ""] ?? "Arden's local service is not running";
  return {
    ok: false as const,
    status: 503,
    statusText: "Service Unavailable",
    contentType: "text/plain",
    data: null,
    text: FAILURE_TEXT[state?.reason ?? ""] ?? serviceText
  };
}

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
  readonly openStream: (
    requestPath: string,
    options?: { readonly signal?: AbortSignal }
  ) => Promise<Response | null>;
  readonly activeRuns: () => Promise<number | undefined>;
  readonly registerIpc: (
    ipcMain: IpcMain,
    trust: TrustPolicies<typeof ipc.service>,
    host: { version: string; system: () => string; openDownload: () => Promise<void> }
  ) => void;
  readonly state: () => Readonly<ServerState> | undefined;
  readonly port: () => number | null;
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
  onComputerCursor = () => {},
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
  onComputerCursor?: (signal: ComputerCursorSignal) => void;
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

  async function openStream(
    requestPath: string,
    options: { readonly signal?: AbortSignal } = {}
  ): Promise<Response | null> {
    const current = connection();
    if (!current) return null;
    try {
      const response = await fetchImpl(serviceUrl(current, requestPath), {
        method: "GET",
        headers: {
          ...apiHeaders(current, undefined),
          Accept: "text/event-stream"
        },
        redirect: "error",
        ...(options.signal ? { signal: options.signal } : {})
      });
      return response.ok ? response : null;
    } catch {
      return null;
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
      onComputerCursor,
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

  async function activeRuns(): Promise<number | undefined> {
    if (supervisor?.getState().status === "stopped") return 0;
    const response = await request({ path: "/chat/runs/status", method: "GET", timeout: 2_000 });
    if (!response.ok) return undefined;
    const runs = fieldOf(response.data, "active_runs");
    return Array.isArray(runs) ? runs.length : undefined;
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
    openStream,
    activeRuns,
    registerIpc,
    state: () => supervisor?.getState(),
    port: () => {
      const current = connection();
      if (!current) return null;
      try {
        const parsed = new URL(current.serverUrl);
        const value = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
        return Number.isInteger(value) && value > 0 ? value : null;
      } catch {
        return null;
      }
    },
    stop: (reason) => Promise.resolve(supervisor?.stop({ reason }))
  };
}
