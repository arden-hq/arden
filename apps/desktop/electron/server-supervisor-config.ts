import fs from "node:fs/promises";
import path from "node:path";
import type { UtilityProcess, utilityProcess as UtilityProcessNamespace } from "electron";
import type { BrowserScopeSnapshot } from "@arden-hq/protocol/browser-scope";
import type { BrowserOperation } from "./browser-tool-operation.cjs";
import { requireCredentialVault } from "./credential-vault-broker.cjs";
import { requireGoogleOAuthClient, type ProviderChange } from "./daemon-messages.cjs";
import { resolveArdenDir } from "./vendor/std.cjs";

export type { ProviderChange };

export const SERVER_STATUS = {
  stopped: "stopped",
  starting: "starting",
  ready: "ready",
  restarting: "restarting",
  draining: "draining",
  failed: "failed"
} as const;
export type ServerStatus = (typeof SERVER_STATUS)[keyof typeof SERVER_STATUS];

export const STOP_REASON = { quit: "quit", restart: "restart" } as const;
export type StopReason = (typeof STOP_REASON)[keyof typeof STOP_REASON];

export const SERVER_START_ERROR = { stopped: "stopped", startFailed: "start_failed" } as const;
type ServerStartError = (typeof SERVER_START_ERROR)[keyof typeof SERVER_START_ERROR];

export interface ServerState {
  status: ServerStatus;
  restartAttempt: number;
  reason: string | null;
  detail: string | null;
  migration?: { step: number; total: number; name: string };
}

export interface ServerConnection {
  serverUrl: string;
  capability: string;
}

export interface CredentialBrokerRequest {
  forceRefresh: boolean;
  signal: AbortSignal;
}

export interface BrowserBrokerRequest {
  sessionId: string;
  scope: BrowserScopeSnapshot;
  operation: BrowserOperation;
  signal: AbortSignal;
}

export interface ServerSupervisorOptions {
  utilityProcess?: Pick<typeof UtilityProcessNamespace, "fork">;
  modulePath?: string;
  databasePath?: string;
  rendererOrigin?: string | null;
  version?: string;
  onStateChange?: (state: Readonly<ServerState>) => void;
  onOperationalEvent?: (event: Readonly<Record<string, unknown>>) => void;
  onProviderChange?: (change: Readonly<ProviderChange>) => void;
  onKeepAwake?: (hold: boolean) => void;
  onLoginPath?: (loginPath: string) => void;
  onStartupPhase?: (startup: { phase: string; launchedAtMs: number; elapsedMs: number }) => void;
  credentialBroker?: (request: CredentialBrokerRequest) => Promise<unknown>;
  credentialVault?: unknown;
  googleOAuthClient?: unknown;
  browserBroker?: (request: BrowserBrokerRequest) => unknown;
  logPath?: string | null;
}

export interface RunningDaemon {
  child: UtilityProcess;
  generation: number;
  capability: string;
  exitPromise: Promise<void>;
  brokerAbort: AbortController;
  credentialRequests: Set<string>;
  credentialVaultRequests: Set<string>;
  browserRequests: Map<string, AbortController>;
  providerWaiters: Array<(change: Readonly<ProviderChange> | null) => void>;
  credentialChangeQueued: boolean;
}

export class ServerSupervisorError extends Error {
  readonly code: ServerStartError | (string & {});

  constructor(code: ServerStartError | (string & {})) {
    super(
      code === SERVER_START_ERROR.stopped
        ? "Arden server start was stopped"
        : "Arden server failed to start"
    );
    this.name = "ServerSupervisorError";
    this.code = code;
  }
}

export function resolveDesktopDataRoot(
  isPackaged: unknown,
  environment: NodeJS.ProcessEnv,
  homePath: unknown
): string {
  if (typeof isPackaged !== "boolean") {
    throw new TypeError("The packaged state must be boolean");
  }
  if (typeof homePath !== "string" || !path.isAbsolute(homePath)) {
    throw new TypeError("The home path must be absolute");
  }
  return resolveArdenDir(isPackaged ? {} : environment, homePath);
}

export async function prepareDatabaseFile(databasePath: string): Promise<void> {
  const directory = path.dirname(databasePath);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const file = await fs.open(databasePath, "a", 0o600);
  await file.close();
  await fs.chmod(databasePath, 0o600);
}

export interface ResolvedSupervisorOptions {
  readonly daemon: Readonly<{
    processes: Pick<typeof UtilityProcessNamespace, "fork">;
    modulePath: string;
    databasePath: string;
    rendererOrigin: string;
    version: string;
  }>;
  readonly onStateChange: (state: Readonly<ServerState>) => void;
  readonly onOperationalEvent: (event: Readonly<Record<string, unknown>>) => void;
  readonly onProviderChange: (change: Readonly<ProviderChange>) => void;
  readonly onKeepAwake: (hold: boolean) => void;
  readonly onLoginPath: (loginPath: string) => void;
  readonly onStartupPhase: (startup: {
    phase: string;
    launchedAtMs: number;
    elapsedMs: number;
  }) => void;
  readonly credentialBroker: (request: CredentialBrokerRequest) => Promise<unknown>;
  readonly credentialVault: unknown;
  readonly googleOAuthClient: unknown;
  readonly browserBroker: (request: BrowserBrokerRequest) => unknown;
  readonly logPath: string | null;
}

export function resolveSupervisorOptions(
  options?: ServerSupervisorOptions
): ResolvedSupervisorOptions {
  const {
    utilityProcess,
    modulePath,
    databasePath,
    rendererOrigin,
    version,
    onStateChange = () => {},
    onOperationalEvent = () => {},
    onProviderChange = () => {},
    onKeepAwake = () => {},
    onLoginPath = () => {},
    onStartupPhase = () => {},
    credentialBroker = async () => null,
    credentialVault = null,
    googleOAuthClient = null,
    browserBroker = async () => {
      throw Object.assign(new Error("Arden Desktop browser is unavailable"), {
        code: "browser_unavailable",
        retryable: true
      });
    },
    logPath = null
  } = options ?? {};

  if (typeof utilityProcess?.fork !== "function")
    throw new TypeError("utilityProcess.fork is required");
  if (typeof modulePath !== "string" || !path.isAbsolute(modulePath)) {
    throw new TypeError("The Arden server module path must be absolute");
  }
  if (typeof rendererOrigin !== "string" || rendererOrigin.length === 0) {
    throw new TypeError("The renderer origin is required");
  }
  if (typeof databasePath !== "string" || !path.isAbsolute(databasePath)) {
    throw new TypeError("The Arden database path must be absolute");
  }
  if (typeof version !== "string" || version.length === 0) {
    throw new TypeError("The Arden server version is required");
  }
  if (typeof credentialBroker !== "function") {
    throw new TypeError("credentialBroker must be a function");
  }
  if (typeof onOperationalEvent !== "function") {
    throw new TypeError("onOperationalEvent must be a function");
  }
  if (typeof onProviderChange !== "function") {
    throw new TypeError("onProviderChange must be a function");
  }
  if (credentialVault !== null) requireCredentialVault(credentialVault);
  if (googleOAuthClient !== null) requireGoogleOAuthClient(googleOAuthClient);
  if (typeof browserBroker !== "function") {
    throw new TypeError("browserBroker must be a function");
  }
  const daemon = Object.freeze({
    processes: utilityProcess,
    modulePath,
    databasePath,
    rendererOrigin,
    version
  });
  return {
    daemon,
    onStateChange,
    onOperationalEvent,
    onProviderChange,
    onKeepAwake,
    onLoginPath,
    onStartupPhase,
    credentialBroker,
    credentialVault,
    googleOAuthClient,
    browserBroker,
    logPath
  };
}
