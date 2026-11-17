const { browserErrorPayload } = require("./browser-tool-errors.cjs");
const { daemonEnvironment } = require("./daemon-environment.cjs");
const { ladderDelayMs, resolveArdenDir } = require("./vendor/std.cjs");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { parseBrowserCancel, parseBrowserDaemonRequest } = require("./browser-tool-host.cjs");
const {
  executeCredentialVaultRequest,
  parseCredentialVaultRequest,
  requireCredentialVault
} = require("./credential-vault-broker.cjs");
const { createDaemonLog } = require("./daemon-log.cjs");
const { awaitDaemonExit } = require("./daemon-stop.cjs");
const {
  EXPECTED_DAEMON_HANDSHAKE,
  captureOutput,
  daemonReady,
  daemonStartFailure,
  diagnosticDetail
} = require("./daemon-process-boundary.cjs");
const { fieldOf, errorText } = require("./unknown.cjs");
const {
  brokerCredential,
  daemonCredentialRequest,
  daemonProviderChange,
  daemonStartupPhase,
  decodeFailureDetail,
  deliverHostSignal,
  isOperationalFrame,
  loadOperationalDecoder,
  operationalEventKey,
  requireGoogleOAuthClient
} = require("./daemon-messages.cjs");

/**
 * @typedef {"stopped" | "starting" | "ready" | "restarting" | "draining" | "failed"} ServerStatus
 */
/** @typedef {{ status: ServerStatus, restartAttempt: number, reason: string | null, detail: string | null, migration?: { step: number, total: number, name: string } }} ServerState */
/** @typedef {{ serverUrl: string, capability: string }} ServerConnection */
/** @typedef {{ forceRefresh: boolean, signal: AbortSignal }} CredentialBrokerRequest */
/** @typedef {{ sessionId: string, scope: import("@arden-hq/protocol/browser-scope").BrowserScopeSnapshot, operation: import("./browser-tool-host.cjs").BrowserOperation, signal: AbortSignal }} BrowserBrokerRequest */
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

const DEFAULT_RESTART_DELAYS_MS = Object.freeze([250, 1_000, 3_000]);
const DEFAULT_STARTUP_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 6_000;
const SCHEMA_CONVERSION_TIMEOUT_MS = 30 * 60_000;
const FINAL_LAUNCH_FAILURES = new Set(["data_newer", "schema_convert_failed"]);
const STOPPED = Symbol("stopped");

class ServerSupervisorError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code === "stopped" ? "Arden server start was stopped" : "Arden server failed to start");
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
  if (process.platform !== "win32") {
    await fs.chmod(databasePath, 0o600);
  }
}

/** @param {ServerSupervisorOptions} [options] */
function createServerSupervisor(options) {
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
  const daemonLog = createDaemonLog({ filePath: logPath });

  /** @type {Set<string>} */
  const announcedOperationalKeys = new Set();
  let desired = false;
  let generation = 0;
  /** @type {RunningDaemon | null} */
  let current = null;
  /** @type {Readonly<ServerConnection> | null} */
  let connection = null;
  /** @type {Promise<Readonly<ServerState>> | null} */
  let startPromise = null;
  /** @type {Promise<unknown> | null} */
  let recoveryPromise = null;
  /** @type {Promise<void> | null} */
  let stopPromise = null;
  /** @type {Promise<void> | null} */
  let restartPromise = null;
  /**
   *  @type {"draining" | "starting" | null} */
  let restartPhase = null;
  let quitDuringRestart = false;
  let stopIsFinal = false;
  /** @type {{ cancel(): void } | null} */
  let pendingDelay = null;
  /** @type {Readonly<ServerState>} */
  let state = Object.freeze({
    status: "stopped",
    restartAttempt: 0,
    reason: null,
    detail: null
  });

  /** @param {ServerState} next */
  function publish(next) {
    state = Object.freeze({ ...next });
    daemonLog.append({ source: "supervisor", event: "state", ...state });
    try {
      onStateChange(state);
    } catch {}
  }

  /** @param {number} attempt @param {string} reason @param {string | null} [detail] */
  function failState(attempt, reason, detail = null) {
    connection = null;
    publish({ status: "failed", restartAttempt: attempt, reason, detail });
  }

  /**
   *  @param {RunningDaemon} running @param {Readonly<ProviderChange> | null} change */
  function settleProviderWaiters(running, change) {
    const waiters = running.providerWaiters.splice(0);
    for (const resolve of waiters) resolve(change);
  }

  /** @param {RunningDaemon} running */
  function postCredentialChanged(running) {
    try {
      running.child.postMessage({ type: "credential_changed" });
    } catch {
      settleProviderWaiters(running, null);
    }
  }

  /**
   * The engine process is gone, crashed or stopped: every run's key session ends with it, so no
   * proxy token it handed to a command outlives it. A restarted engine asks again.
   */
  function endKeySessions() {
    const vault = /** @type {{ endAllKeySessions?: unknown } | null} */ (credentialVault);
    if (vault !== null && typeof vault.endAllKeySessions === "function") vault.endAllKeySessions();
  }

  /** @param {number} delayMs @returns {Promise<boolean>} */
  function waitForRestart(delayMs) {
    if (delayMs === 0) return Promise.resolve(desired);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingDelay = null;
        resolve(desired);
      }, delayMs);
      pendingDelay = {
        cancel() {
          clearTimeout(timer);
          pendingDelay = null;
          resolve(false);
        }
      };
    });
  }

  /** @param {number} attempt @returns {Promise<Readonly<ServerState>>} */
  function launchOnce(attempt) {
    return new Promise((resolve, reject) => {
      const launchedAt = performance.now();
      const launchGeneration = ++generation;
      const capability = randomBytes(32).toString("base64url");
      const brokerAbort = new AbortController();
      /** @type {import("electron").UtilityProcess} */
      let child;
      let settled = false;
      let ready = false;
      /** @type {string | null} */
      let lastDiagnostic = null;
      /** @type {PromiseWithResolvers<void>} */
      const { promise: exitPromise, resolve: resolveExit } = Promise.withResolvers();

      /** @param {string} reason @param {boolean} kill @param {string | null} [detail] */
      const failLaunch = (reason, kill, detail = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        connection = null;
        brokerAbort.abort();
        settleProviderWaiters(running, null);
        if (kill) child?.kill();
        const failureDetail = detail ?? lastDiagnostic;
        daemonLog.append({
          source: "supervisor",
          event: "launch_failed",
          generation: launchGeneration,
          attempt,
          reason,
          detail: failureDetail
        });
        reject({ reason, detail: failureDetail });
      };

      try {
        child = daemon.processes.fork(daemon.modulePath, [], {
          serviceName: "Agent runtime",
          stdio: "pipe",
          env: daemonEnvironment()
        });
      } catch (cause) {
        brokerAbort.abort();
        const detail = diagnosticDetail(errorText(cause));
        daemonLog.append({
          source: "supervisor",
          event: "spawn_failed",
          generation: launchGeneration,
          attempt,
          detail
        });
        reject({ reason: "start_failed", detail });
        return;
      }

      let retainStdoutDiagnostic = false;
      /** @param {"stdout" | "stderr"} source @param {string} message */
      const onOutputLine = (source, message) => {
        if (source === "stdout") {
          const header = /^\[[^\]]+\]\s+(TRACE|DEBUG|INFO|WARN|ERROR)\b/.exec(message);
          if (header !== null) {
            retainStdoutDiagnostic = header[1] === "WARN" || header[1] === "ERROR";
          }
          if (!retainStdoutDiagnostic) return;
        }
        if (source === "stderr") lastDiagnostic = diagnosticDetail(message);
        daemonLog.append({
          source,
          event: "output",
          generation: launchGeneration,
          attempt,
          message
        });
      };
      const stdoutCapture = captureOutput(child.stdout, "stdout", onOutputLine);
      const stderrCapture = captureOutput(child.stderr, "stderr", onOutputLine);

      /** @type {RunningDaemon} */
      const running = {
        child,
        generation: launchGeneration,
        capability,
        exitPromise,
        brokerAbort,
        credentialRequests: new Set(),
        credentialVaultRequests: new Set(),
        browserRequests: new Map(),
        providerWaiters: [],
        credentialChangeQueued: false
      };
      current = running;

      let startupTimer = setTimeout(
        () => failLaunch("start_timeout", true),
        DEFAULT_STARTUP_TIMEOUT_MS
      );

      child.once("spawn", () => {
        daemonLog.append({
          source: "supervisor",
          event: "spawned",
          elapsedMs: Math.round(performance.now() - launchedAt),
          generation: launchGeneration,
          attempt,
          pid: Number.isSafeInteger(child.pid) ? child.pid : null
        });
        if (!desired || current?.generation !== launchGeneration) {
          try {
            child.postMessage({ type: "stop" });
          } catch {
            child.kill();
          }
          return;
        }
        try {
          child.postMessage({
            type: "start",
            options: {
              hostname: "127.0.0.1",
              port: 0,
              version: daemon.version,
              databasePath: daemon.databasePath,
              rendererOrigin: daemon.rendererOrigin,
              handshake: {
                protocolVersion: EXPECTED_DAEMON_HANDSHAKE.protocolVersion,
                schemaVersion: EXPECTED_DAEMON_HANDSHAKE.schemaVersion
              },
              ...(googleOAuthClient === null ? {} : { googleOAuthClient }),
              ...(process.env.ARDEN_EPHEMERAL === "1" ? { sharedSkillRoots: [] } : {})
            },
            capability
          });
        } catch {
          failLaunch("start_failed", true);
        }
      });

      child.on("error", (error) => {
        lastDiagnostic = diagnosticDetail(fieldOf(error, "message") ?? String(error));
        daemonLog.append({
          source: "supervisor",
          event: "process_error",
          generation: launchGeneration,
          attempt,
          detail: lastDiagnostic
        });
        if (!ready) failLaunch("start_failed", false, lastDiagnostic);
      });

      child.on("message", (message) => {
        if (current?.generation !== launchGeneration) return;
        if (settled && !ready) return;
        if (isOperationalFrame(message)) {
          void loadOperationalDecoder()
            .then((decode) => decode(message))
            .then((frame) => {
              if (current?.generation !== launchGeneration) return;
              const event = frame.event;
              daemonLog.append({
                source: "daemon",
                event: "operational_event",
                generation: launchGeneration,
                attempt,
                ...event
              });
              const key = operationalEventKey(event);
              const repeat = key !== null && announcedOperationalKeys.has(key);
              if (key !== null) announcedOperationalKeys.add(key);
              try {
                onOperationalEvent(Object.freeze({ ...event, repeat }));
              } catch {}
            })
            .catch((cause) => {
              if (current?.generation !== launchGeneration) return;
              daemonLog.append({
                source: "supervisor",
                event: "operational_event_invalid",
                generation: launchGeneration,
                attempt,
                detail: decodeFailureDetail(cause)
              });
            });
          return;
        }
        if (deliverHostSignal(message, { onKeepAwake, onLoginPath })) return;
        const providerChange = daemonProviderChange(message);
        if (providerChange !== null) {
          if (!ready) return;
          daemonLog.append({
            source: "supervisor",
            event: providerChange.ok ? "provider_changed" : "provider_change_failed",
            generation: launchGeneration,
            attempt,
            ...providerChange
          });
          const change = Object.freeze(providerChange);
          settleProviderWaiters(running, change);
          try {
            onProviderChange(change);
          } catch {}
          return;
        }
        const startupPhase = daemonStartupPhase(message);
        if (startupPhase !== null) {
          if (!ready && !settled && startupPhase.phase === "schema_conversion_started") {
            clearTimeout(startupTimer);
            startupTimer = setTimeout(
              () => failLaunch("start_timeout", true),
              SCHEMA_CONVERSION_TIMEOUT_MS
            );
          }
          if (!ready && !settled && "migration" in startupPhase)
            publish({ ...state, migration: startupPhase.migration });
          if (!ready) {
            const elapsedMs = Math.round(performance.now() - launchedAt);
            daemonLog.append({
              source: "supervisor",
              event: "startup_phase",
              generation: launchGeneration,
              attempt,
              elapsedMs,
              ...startupPhase
            });
            try {
              onStartupPhase({ phase: startupPhase.phase, launchedAtMs: launchedAt, elapsedMs });
            } catch {}
          }
          return;
        }
        const browserCancel = parseBrowserCancel(message);
        if (browserCancel !== null) {
          running.browserRequests.get(browserCancel.requestId)?.abort();
          return;
        }
        const browserRequest = parseBrowserDaemonRequest(message);
        if (browserRequest !== null) {
          if (running.browserRequests.has(browserRequest.requestId)) return;
          const controller = new AbortController();
          const abort = () => controller.abort();
          brokerAbort.signal.addEventListener("abort", abort, { once: true });
          running.browserRequests.set(browserRequest.requestId, controller);
          void Promise.resolve()
            .then(() =>
              browserBroker({
                sessionId: browserRequest.sessionId,
                scope: browserRequest.scope,
                operation: browserRequest.operation,
                signal: controller.signal
              })
            )
            .then((output) => ({ ok: true, output }))
            .catch((cause) => ({ ok: false, error: browserErrorPayload(cause) }))
            .then((response) => {
              running.browserRequests.delete(browserRequest.requestId);
              brokerAbort.signal.removeEventListener("abort", abort);
              if (
                brokerAbort.signal.aborted ||
                !desired ||
                current?.generation !== launchGeneration
              )
                return;
              try {
                child.postMessage({
                  type: "browser_response",
                  requestId: browserRequest.requestId,
                  ...response
                });
              } catch {}
            });
          return;
        }
        const credentialRequest = daemonCredentialRequest(message);
        if (credentialRequest !== null) {
          if (running.credentialRequests.has(credentialRequest.requestId)) return;
          if (!ready)
            daemonLog.append({
              source: "supervisor",
              event: "credential_requested",
              generation: launchGeneration,
              attempt,
              elapsedMs: Math.round(performance.now() - launchedAt)
            });
          running.credentialRequests.add(credentialRequest.requestId);
          void Promise.resolve()
            .then(() =>
              credentialBroker({
                forceRefresh: credentialRequest.forceRefresh,
                signal: brokerAbort.signal
              })
            )
            .then((value) => ({ ok: true, credential: brokerCredential(value) }))
            .catch(() => ({ ok: false }))
            .then((response) => {
              running.credentialRequests.delete(credentialRequest.requestId);
              if (
                brokerAbort.signal.aborted ||
                !desired ||
                current?.generation !== launchGeneration
              )
                return;
              try {
                if (!ready)
                  daemonLog.append({
                    source: "supervisor",
                    event: "credential_resolved",
                    generation: launchGeneration,
                    attempt,
                    elapsedMs: Math.round(performance.now() - launchedAt)
                  });
                child.postMessage({
                  type: "credential_response",
                  requestId: credentialRequest.requestId,
                  ...response
                });
              } catch {}
            });
          return;
        }
        const credentialVaultRequest = parseCredentialVaultRequest(message);
        if (credentialVaultRequest !== null) {
          const requestId =
            credentialVaultRequest.kind === "request"
              ? credentialVaultRequest.request.requestId
              : credentialVaultRequest.requestId;
          if (running.credentialVaultRequests.has(requestId)) return;
          running.credentialVaultRequests.add(requestId);
          const execution =
            credentialVaultRequest.kind === "request"
              ? executeCredentialVaultRequest(credentialVault, credentialVaultRequest.request)
              : Promise.reject(new TypeError("Invalid credential vault request"));
          void execution
            .then((value) => ({ ok: true, value }))
            .catch(() => ({ ok: false }))
            .then((response) => {
              running.credentialVaultRequests.delete(requestId);
              if (
                brokerAbort.signal.aborted ||
                !desired ||
                current?.generation !== launchGeneration
              )
                return;
              try {
                child.postMessage({
                  type: "credential_vault_response",
                  requestId,
                  ...response
                });
              } catch {}
            });
          return;
        }
        const failure = daemonStartFailure(message);
        if (failure !== null && !ready) {
          failLaunch(failure.reason, true, failure.detail);
          return;
        }

        const daemonReadyMessage = daemonReady(message, daemon.version);
        if (daemonReadyMessage === null) return;
        if (daemonReadyMessage.kind === "failure") {
          failLaunch(daemonReadyMessage.reason, true, daemonReadyMessage.detail);
          return;
        }
        if (!desired) {
          try {
            child.postMessage({ type: "stop" });
          } catch {
            child.kill();
          }
          return;
        }

        ready = true;
        settled = true;
        clearTimeout(startupTimer);
        connection = Object.freeze({ serverUrl: daemonReadyMessage.serverUrl, capability });
        daemonLog.append({
          source: "supervisor",
          event: "ready",
          elapsedMs: Math.round(performance.now() - launchedAt),
          generation: launchGeneration,
          attempt,
          appVersion: daemon.version,
          ...EXPECTED_DAEMON_HANDSHAKE
        });
        publish({ status: "ready", restartAttempt: attempt, reason: null, detail: null });
        resolve(state);
        if (running.credentialChangeQueued) {
          running.credentialChangeQueued = false;
          postCredentialChanged(running);
        }
      });

      child.once(
        "exit",
        /** @param {number} code @param {unknown} [signal] */ (code, signal) => {
          stdoutCapture.dispose();
          stderrCapture.dispose();
          daemonLog.append({
            source: "supervisor",
            event: "exit",
            generation: launchGeneration,
            attempt,
            code: Number.isInteger(code) ? code : null,
            signal: typeof signal === "string" ? signal : null,
            detail: lastDiagnostic
          });
          resolveExit(daemonLog.flush());
          endKeySessions();
          settleProviderWaiters(running, null);
          onKeepAwake(false);
          if (current?.generation !== launchGeneration) return;
          brokerAbort.abort();
          current = null;
          connection = null;
          clearTimeout(startupTimer);

          if (!ready) {
            failLaunch("crashed", false, lastDiagnostic);
            return;
          }
          if (desired) beginRecovery(1, "crashed");
        }
      );
    });
  }

  /** @param {number} attempt @param {string | null} [previousReason] @returns {Promise<Readonly<ServerState>>} */
  async function runUntilReady(attempt, previousReason = null) {
    let nextAttempt = attempt;
    let reason = previousReason;
    /** @type {string | null} */
    let detail = null;

    while (desired) {
      if (nextAttempt > DEFAULT_RESTART_DELAYS_MS.length) {
        failState(nextAttempt - 1, reason ?? "start_failed", detail);
        throw new ServerSupervisorError(reason ?? "start_failed");
      }
      if (nextAttempt > 0) {
        publish({
          status: "restarting",
          restartAttempt: nextAttempt,
          reason: reason ?? "crashed",
          detail
        });
        const delay = ladderDelayMs(DEFAULT_RESTART_DELAYS_MS, nextAttempt);
        const shouldContinue = await waitForRestart(delay);
        if (!shouldContinue) throw STOPPED;
      } else {
        publish({ status: "starting", restartAttempt: 0, reason: null, detail: null });
      }

      try {
        return await launchOnce(nextAttempt);
      } catch (failure) {
        const failureReason = fieldOf(failure, "reason");
        const failureDetail = fieldOf(failure, "detail");
        reason = typeof failureReason === "string" ? failureReason : "start_failed";
        detail = typeof failureDetail === "string" ? failureDetail : null;
        if (FINAL_LAUNCH_FAILURES.has(reason)) {
          failState(nextAttempt, reason, detail);
          throw new ServerSupervisorError(reason);
        }
        nextAttempt += 1;
      }
    }

    throw STOPPED;
  }

  /** @param {number} attempt @param {string} reason */
  function beginRecovery(attempt, reason) {
    if (!desired || recoveryPromise !== null) return;
    connection = null;
    recoveryPromise = runUntilReady(attempt, reason)
      .catch((error) => {
        if (error !== STOPPED && state.status !== "failed") failState(attempt, reason);
      })
      .finally(() => {
        recoveryPromise = null;
      });
  }

  /** @returns {Promise<Readonly<ServerState>>} */
  function start() {
    if (connection !== null) return Promise.resolve(state);
    if (startPromise !== null) return startPromise;
    if (recoveryPromise !== null) return recoveryPromise.then(() => state);
    if (stopPromise !== null) return stopPromise.then(start);
    if (state.status === "failed") {
      return Promise.reject(new ServerSupervisorError(state.reason ?? "start_failed"));
    }

    desired = true;
    startPromise = prepareDatabaseFile(daemon.databasePath)
      .then(() => runUntilReady(0))
      .catch((error) => {
        if (error === STOPPED) throw new ServerSupervisorError("stopped");
        if (state.status !== "failed") failState(0, "start_failed");
        throw error instanceof ServerSupervisorError
          ? error
          : new ServerSupervisorError("start_failed");
      })
      .finally(() => {
        startPromise = null;
      });
    return startPromise;
  }

  /**
   *  @param {{ between?: boolean, reason?: "quit" | "restart" }} [options]
   *  @returns {Promise<void>} */
  function stop({ between = false, reason = "quit" } = {}) {
    if (!between && restartPromise !== null && restartPhase === "draining") {
      quitDuringRestart = true;
      return restartPromise.then(
        () => undefined,
        () => undefined
      );
    }
    if (stopPromise !== null) return stopPromise;
    stopIsFinal = !between;
    desired = false;
    connection = null;
    pendingDelay?.cancel();
    const running = current;
    const activeStart = startPromise;
    const activeRecovery = recoveryPromise;

    stopPromise = (async () => {
      if (running !== null) {
        daemonLog.append({
          source: "supervisor",
          event: "stop_requested",
          generation: running.generation,
          reason,
          budgetMs: STOP_TIMEOUT_MS
        });
        running.brokerAbort.abort();
        try {
          running.child.postMessage({
            type: "stop",
            reason: between ? "restart" : reason,
            budgetMs: Math.max(0, STOP_TIMEOUT_MS - 500)
          });
        } catch {
          running.child.kill();
        }
        await awaitDaemonExit({
          running,
          graceMs: STOP_TIMEOUT_MS,
          log: (event) => daemonLog.append(event)
        });
        if (current?.generation === running.generation) current = null;
        if (between && state.status === "draining" && !quitDuringRestart) {
          publish({ status: "restarting", restartAttempt: 0, reason: null, detail: null });
        }
      }
      await Promise.all([
        activeStart?.catch(() => undefined),
        activeRecovery?.catch(() => undefined)
      ]);
      if (!between) publish({ status: "stopped", restartAttempt: 0, reason: null, detail: null });
      await daemonLog.flush();
    })().finally(() => {
      stopPromise = null;
    });
    return stopPromise;
  }

  /**
   *  @returns {Promise<void>} */
  function restart() {
    if (restartPromise !== null) return restartPromise;
    if (stopPromise !== null && stopIsFinal) return stopPromise;
    publish({
      status: current !== null ? "draining" : "restarting",
      restartAttempt: 0,
      reason: null,
      detail: null
    });
    restartPhase = "draining";
    const run = (async () => {
      await stop({ between: true });
      if (quitDuringRestart) {
        publish({ status: "stopped", restartAttempt: 0, reason: null, detail: null });
        return;
      }
      restartPhase = "starting";
      await start();
    })();
    restartPromise = run;
    const clear = () => {
      if (restartPromise !== run) return;
      restartPromise = null;
      restartPhase = null;
      quitDuringRestart = false;
    };
    void run.then(clear, clear);
    return run;
  }

  /**
   *  @returns {Promise<Readonly<ProviderChange> | null>} */
  function credentialChanged() {
    const running = current;
    if (running === null || !desired) return Promise.resolve(null);
    return new Promise((resolve) => {
      running.providerWaiters.push(resolve);
      if (connection !== null) postCredentialChanged(running);
      else running.credentialChangeQueued = true;
    });
  }

  /** @param {boolean} asleep */
  function systemSleep(asleep) {
    if (connection !== null) current?.child.postMessage({ type: "system_sleep", asleep });
  }

  return Object.freeze({
    start,
    stop,
    restart,
    credentialChanged,
    systemSleep,
    getState: () => state,
    getConnection: () => connection
  });
}

module.exports = {
  createServerSupervisor,
  resolveDesktopDataRoot
};
