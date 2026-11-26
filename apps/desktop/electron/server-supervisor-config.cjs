const fs = require("node:fs/promises");
const path = require("node:path");
const { resolveArdenDir } = require("./vendor/std.cjs");
const { requireCredentialVault } = require("./credential-vault-broker.cjs");
const { requireGoogleOAuthClient } = require("./daemon-messages.cjs");

/**
 * @typedef {"stopped" | "starting" | "ready" | "restarting" | "draining" | "failed"} ServerStatus
 */
/** @typedef {{ status: ServerStatus, restartAttempt: number, reason: string | null, detail: string | null, migration?: { step: number, total: number, name: string } }} ServerState */
/** @typedef {{ serverUrl: string, capability: string }} ServerConnection */
/** @typedef {{ forceRefresh: boolean, signal: AbortSignal }} CredentialBrokerRequest */
/** @typedef {{ sessionId: string, scope: import("@arden-hq/protocol/browser-scope").BrowserScopeSnapshot, operation: import("./browser-tool-operation.cjs").BrowserOperation, signal: AbortSignal }} BrowserBrokerRequest */
/** @typedef {import("./daemon-messages.cjs").ProviderChange} ProviderChange */
/**
 * @typedef {{
 *   utilityProcess?: Pick<typeof import("electron").utilityProcess, "fork">,
 *   modulePath?: string,
 *   databasePath?: string,
 *   rendererOrigin?: string | null,
 *   version?: string,
 *   onStateChange?: (state: Readonly<ServerState>) => void,
 *   onOperationalEvent?: (event: Readonly<Record<string, unknown>>) => void,
 *   onProviderChange?: (change: Readonly<ProviderChange>) => void,
 *   onKeepAwake?: (hold: boolean) => void,
 *   onLoginPath?: (path: string) => void,
 *   onStartupPhase?: (startup: { phase: string, launchedAtMs: number, elapsedMs: number }) => void,
 *   credentialBroker?: (request: CredentialBrokerRequest) => Promise<unknown>,
 *   credentialVault?: unknown,
 *   googleOAuthClient?: unknown,
 *   browserBroker?: (request: BrowserBrokerRequest) => unknown,
 *   logPath?: string | null,
 * }} ServerSupervisorOptions
 */
/**
 * @typedef {{
 *   child: import("electron").UtilityProcess,
 *   generation: number,
 *   capability: string,
 *   exitPromise: Promise<void>,
 *   brokerAbort: AbortController,
 *   credentialRequests: Set<string>,
 *   credentialVaultRequests: Set<string>,
 *   browserRequests: Map<string, AbortController>,
 *   providerWaiters: Array<(change: Readonly<ProviderChange> | null) => void>,
 *   credentialChangeQueued: boolean,
 * }} RunningDaemon
 */

const SERVER_STATUS = Object.freeze({
  stopped: "stopped",
  starting: "starting",
  ready: "ready",
  restarting: "restarting",
  draining: "draining",
  failed: "failed"
});
const STOP_REASON = Object.freeze({ quit: "quit", restart: "restart" });
const RESTART_PHASE = Object.freeze({ draining: "draining", starting: "starting" });
const SERVER_START_ERROR = Object.freeze({ stopped: "stopped", startFailed: "start_failed" });

class ServerSupervisorError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(
      code === SERVER_START_ERROR.stopped
        ? "Arden server start was stopped"
        : "Arden server failed to start"
    );
    this.name = "ServerSupervisorError";
    this.code = code;
  }
}

/** @param {unknown} isPackaged @param {NodeJS.ProcessEnv} environment @param {unknown} homePath */
function resolveDesktopDataRoot(isPackaged, environment, homePath) {
  if (typeof isPackaged !== "boolean") {
    throw new TypeError("The packaged state must be boolean");
  }
  if (typeof homePath !== "string" || !path.isAbsolute(homePath)) {
    throw new TypeError("The home path must be absolute");
  }
  return resolveArdenDir(isPackaged ? {} : environment, homePath);
}

/** @param {string} databasePath */
async function prepareDatabaseFile(databasePath) {
  const directory = path.dirname(databasePath);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const file = await fs.open(databasePath, "a", 0o600);
  await file.close();
  await fs.chmod(databasePath, 0o600);
}

/** @param {ServerSupervisorOptions} [options] */
function resolveSupervisorOptions(options) {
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

module.exports = {
  RESTART_PHASE,
  SERVER_START_ERROR,
  SERVER_STATUS,
  STOP_REASON,
  ServerSupervisorError,
  prepareDatabaseFile,
  resolveDesktopDataRoot,
  resolveSupervisorOptions
};
