const { randomBytes } = require("node:crypto");
const { daemonEnvironment } = require("./daemon-environment.ts");
const { errorText, fieldOf } = require("./unknown.cjs");
const {
  EXPECTED_DAEMON_HANDSHAKE,
  READY_KIND,
  captureOutput,
  daemonReady,
  daemonStartFailure,
  diagnosticDetail
} = require("./daemon-process-boundary.cjs");
const { ephemeralRequested } = require("./ephemeral-profile.cjs");
const {
  STARTUP_PHASE,
  daemonProviderChange,
  daemonStartupPhase,
  decodeFailureDetail,
  deliverHostSignal,
  isOperationalFrame,
  loadOperationalDecoder,
  operationalEventKey
} = require("./daemon-messages.cjs");

const DEFAULT_STARTUP_TIMEOUT_MS = 60_000;
const SCHEMA_CONVERSION_TIMEOUT_MS = 30 * 60_000;
const OUTPUT_SOURCE = Object.freeze({ stdout: "stdout", stderr: "stderr" });
const LOG_LEVEL_RETAINED = new Set(["WARN", "ERROR"]);

/**
 * @typedef {{
 *   run: { desired: boolean, generation: number, readyAt: number | null, current: import("./server-supervisor-config.ts").RunningDaemon | null, connection: Readonly<import("./server-supervisor-config.ts").ServerConnection> | null, state: Readonly<import("./server-supervisor-config.ts").ServerState> },
 *   daemon: Readonly<{ processes: Pick<typeof import("electron").utilityProcess, "fork">, modulePath: string, databasePath: string, rendererOrigin: string, version: string }>,
 *   daemonLog: ReturnType<typeof import("./daemon-log.cjs").createDaemonLog>,
 *   hooks: Pick<ReturnType<typeof import("./server-supervisor-config.ts").resolveSupervisorOptions>, "onKeepAwake" | "onLoginPath" | "onComputerCursor" | "onOperationalEvent" | "onProviderChange" | "onStartupPhase">,
 *   relay: (message: unknown, context: import("./daemon-request-relay.cjs").RelayContext) => boolean,
 *   googleOAuthClient: unknown,
 *   announcedOperationalKeys: Set<string>,
 *   publish: (next: import("./server-supervisor-config.ts").ServerState) => void,
 *   beginRecovery: (attempt: number, reason: string) => void,
 *   endKeySessions: () => void,
 *   settleProviderWaiters: (running: import("./server-supervisor-config.ts").RunningDaemon, change: Readonly<import("./server-supervisor-config.ts").ProviderChange> | null) => void,
 *   postCredentialChanged: (running: import("./server-supervisor-config.ts").RunningDaemon) => void,
 * }} LaunchHost
 */

/** @param {LaunchHost} host @param {number} attempt @returns {Promise<Readonly<import("./server-supervisor-config.ts").ServerState>>} */
function launchDaemon(host, attempt) {
  const {
    run,
    daemon,
    daemonLog,
    hooks,
    relay,
    googleOAuthClient,
    announcedOperationalKeys,
    publish,
    beginRecovery,
    endKeySessions,
    settleProviderWaiters,
    postCredentialChanged
  } = host;
  return new Promise((resolve, reject) => {
    const launchedAt = performance.now();
    const launchGeneration = ++run.generation;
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
      run.connection = null;
      brokerAbort.abort();
      settleProviderWaiters(running, null);
      if (run.current?.generation === launchGeneration) {
        endKeySessions();
        hooks.onKeepAwake(false);
        hooks.onComputerCursor({ kind: "hide" });
      }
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
      if (source === OUTPUT_SOURCE.stdout) {
        const header = /^\[[^\]]+\]\s+(TRACE|DEBUG|INFO|WARN|ERROR)\b/.exec(message);
        if (header !== null) {
          retainStdoutDiagnostic = LOG_LEVEL_RETAINED.has(header[1]);
        }
        if (!retainStdoutDiagnostic) return;
      }
      if (source === OUTPUT_SOURCE.stderr) lastDiagnostic = diagnosticDetail(message);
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

    /** @type {import("./server-supervisor-config.ts").RunningDaemon} */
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
    run.current = running;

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
      if (!run.desired || run.current?.generation !== launchGeneration) {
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
            ...(ephemeralRequested(process.env) ? { sharedSkillRoots: [] } : {})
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
      if (run.current?.generation !== launchGeneration) return;
      if (settled && !ready) return;
      if (isOperationalFrame(message)) {
        void loadOperationalDecoder()
          .then((decode) => decode(message))
          .then((frame) => {
            if (run.current?.generation !== launchGeneration) return;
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
              hooks.onOperationalEvent(Object.freeze({ ...event, repeat }));
            } catch {}
          })
          .catch((cause) => {
            if (run.current?.generation !== launchGeneration) return;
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
      if (deliverHostSignal(message, hooks)) return;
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
          hooks.onProviderChange(change);
        } catch {}
        return;
      }
      const startupPhase = daemonStartupPhase(message);
      if (startupPhase !== null) {
        if (!ready && !settled && startupPhase.phase === STARTUP_PHASE.schemaConversionStarted) {
          clearTimeout(startupTimer);
          startupTimer = setTimeout(
            () => failLaunch("start_timeout", true),
            SCHEMA_CONVERSION_TIMEOUT_MS
          );
        }
        if (!ready && !settled && "migration" in startupPhase)
          publish({ ...run.state, migration: startupPhase.migration });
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
            hooks.onStartupPhase({
              phase: startupPhase.phase,
              launchedAtMs: launchedAt,
              elapsedMs
            });
          } catch {}
        }
        return;
      }
      const relayContext = {
        running,
        live: () =>
          !brokerAbort.signal.aborted &&
          run.desired &&
          run.current?.generation === launchGeneration,
        ready: () => ready,
        /** @param {string} event @param {Record<string, unknown>} [extra] */
        log: (event, extra) =>
          daemonLog.append({
            source: "supervisor",
            event,
            generation: launchGeneration,
            attempt,
            ...(extra ?? { elapsedMs: Math.round(performance.now() - launchedAt) })
          })
      };
      if (relay(message, relayContext)) return;
      const failure = daemonStartFailure(message);
      if (failure !== null && !ready) {
        failLaunch(failure.reason, true, failure.detail);
        return;
      }

      const daemonReadyMessage = daemonReady(message, daemon.version);
      if (daemonReadyMessage === null) return;
      if (daemonReadyMessage.kind === READY_KIND.failure) {
        failLaunch(daemonReadyMessage.reason, true, daemonReadyMessage.detail);
        return;
      }
      if (!run.desired) {
        try {
          child.postMessage({ type: "stop" });
        } catch {
          child.kill();
        }
        return;
      }

      ready = true;
      settled = true;
      run.readyAt = performance.now();
      clearTimeout(startupTimer);
      run.connection = Object.freeze({ serverUrl: daemonReadyMessage.serverUrl, capability });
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
      resolve(run.state);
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
        settleProviderWaiters(running, null);
        if (run.current?.generation !== launchGeneration) return;
        endKeySessions();
        hooks.onKeepAwake(false);
        hooks.onComputerCursor({ kind: "hide" });
        brokerAbort.abort();
        run.current = null;
        run.connection = null;
        clearTimeout(startupTimer);

        if (!ready) {
          failLaunch("crashed", false, lastDiagnostic);
          return;
        }
        if (run.desired) beginRecovery(1, "crashed");
      }
    );
  });
}

module.exports = { launchDaemon };
