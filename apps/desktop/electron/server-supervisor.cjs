const { ladderDelayMs } = require("./vendor/std.cjs");
const { createDaemonLog } = require("./daemon-log.cjs");
const { awaitDaemonExit } = require("./daemon-stop.cjs");
const { fieldOf } = require("./unknown.cjs");
const { launchDaemon } = require("./daemon-launch.cjs");
const { createRequestRelay } = require("./daemon-request-relay.cjs");
const {
  RESTART_PHASE,
  SERVER_START_ERROR,
  SERVER_STATUS,
  STOP_REASON,
  ServerSupervisorError,
  prepareDatabaseFile,
  resolveDesktopDataRoot,
  resolveSupervisorOptions
} = require("./server-supervisor-config.cjs");

/** @typedef {import("./server-supervisor-config.cjs").ServerSupervisorOptions} ServerSupervisorOptions */
/** @typedef {import("./server-supervisor-config.cjs").ServerState} ServerState */
/** @typedef {import("./server-supervisor-config.cjs").ServerConnection} ServerConnection */
/** @typedef {import("./server-supervisor-config.cjs").RunningDaemon} RunningDaemon */
/** @typedef {import("./server-supervisor-config.cjs").ProviderChange} ProviderChange */

const DEFAULT_RESTART_DELAYS_MS = Object.freeze([250, 1_000, 3_000]);
const STOP_TIMEOUT_MS = 6_000;
const FINAL_LAUNCH_FAILURES = new Set(["data_newer", "schema_convert_failed"]);
const STOPPED = Symbol("stopped");

/** @param {ServerSupervisorOptions} [options] */
function createServerSupervisor(options) {
  const {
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
  } = resolveSupervisorOptions(options);
  const daemonLog = createDaemonLog({ filePath: logPath });
  const relay = createRequestRelay({ credentialBroker, credentialVault, browserBroker });
  /** @type {Set<string>} */
  const announcedOperationalKeys = new Set();
  const run = {
    desired: false,
    generation: 0,
    /** @type {RunningDaemon | null} */
    current: null,
    /** @type {Readonly<ServerConnection> | null} */
    connection: null,
    /** @type {Readonly<ServerState>} */
    state: Object.freeze({
      status: SERVER_STATUS.stopped,
      restartAttempt: 0,
      reason: null,
      detail: null
    })
  };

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
  /** @param {ServerState} next */
  function publish(next) {
    run.state = Object.freeze({ ...next });
    daemonLog.append({ source: "supervisor", event: "state", ...run.state });
    try {
      onStateChange(run.state);
    } catch {}
  }

  /** @param {number} attempt @param {string} reason @param {string | null} [detail] */
  function failState(attempt, reason, detail = null) {
    run.connection = null;
    publish({ status: SERVER_STATUS.failed, restartAttempt: attempt, reason, detail });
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

  function endKeySessions() {
    const vault = /** @type {{ endAllKeySessions?: unknown } | null} */ (credentialVault);
    if (vault !== null && typeof vault.endAllKeySessions === "function") vault.endAllKeySessions();
  }

  /** @param {number} delayMs @returns {Promise<boolean>} */
  function waitForRestart(delayMs) {
    if (delayMs === 0) return Promise.resolve(run.desired);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingDelay = null;
        resolve(run.desired);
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

  /** @param {number} attempt */
  const launchOnce = (attempt) =>
    launchDaemon(
      {
        run,
        daemon,
        daemonLog,
        hooks: { onKeepAwake, onLoginPath, onOperationalEvent, onProviderChange, onStartupPhase },
        relay,
        googleOAuthClient,
        announcedOperationalKeys,
        publish,
        beginRecovery,
        endKeySessions,
        settleProviderWaiters,
        postCredentialChanged
      },
      attempt
    );

  /** @param {number} attempt @param {string | null} [previousReason] @returns {Promise<Readonly<ServerState>>} */
  async function runUntilReady(attempt, previousReason = null) {
    let nextAttempt = attempt;
    let reason = previousReason;
    /** @type {string | null} */
    let detail = null;

    while (run.desired) {
      if (nextAttempt > DEFAULT_RESTART_DELAYS_MS.length) {
        failState(nextAttempt - 1, reason ?? SERVER_START_ERROR.startFailed, detail);
        throw new ServerSupervisorError(reason ?? SERVER_START_ERROR.startFailed);
      }
      if (nextAttempt > 0) {
        publish({
          status: SERVER_STATUS.restarting,
          restartAttempt: nextAttempt,
          reason: reason ?? "crashed",
          detail
        });
        const delay = ladderDelayMs(DEFAULT_RESTART_DELAYS_MS, nextAttempt);
        const shouldContinue = await waitForRestart(delay);
        if (!shouldContinue) throw STOPPED;
      } else {
        publish({ status: SERVER_STATUS.starting, restartAttempt: 0, reason: null, detail: null });
      }

      try {
        return await launchOnce(nextAttempt);
      } catch (failure) {
        const failureReason = fieldOf(failure, "reason");
        const failureDetail = fieldOf(failure, "detail");
        reason = typeof failureReason === "string" ? failureReason : SERVER_START_ERROR.startFailed;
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
    if (!run.desired || recoveryPromise !== null) return;
    run.connection = null;
    recoveryPromise = runUntilReady(attempt, reason)
      .catch((error) => {
        if (error !== STOPPED && run.state.status !== SERVER_STATUS.failed)
          failState(attempt, reason);
      })
      .finally(() => {
        recoveryPromise = null;
      });
  }

  /** @returns {Promise<Readonly<ServerState>>} */
  function start() {
    if (run.connection !== null) return Promise.resolve(run.state);
    if (startPromise !== null) return startPromise;
    if (recoveryPromise !== null) return recoveryPromise.then(() => run.state);
    if (stopPromise !== null) return stopPromise.then(start);
    if (run.state.status === SERVER_STATUS.failed) {
      return Promise.reject(
        new ServerSupervisorError(run.state.reason ?? SERVER_START_ERROR.startFailed)
      );
    }

    run.desired = true;
    startPromise = prepareDatabaseFile(daemon.databasePath)
      .then(() => runUntilReady(0))
      .catch((error) => {
        if (error === STOPPED) throw new ServerSupervisorError(SERVER_START_ERROR.stopped);
        if (run.state.status !== SERVER_STATUS.failed) failState(0, SERVER_START_ERROR.startFailed);
        throw error instanceof ServerSupervisorError
          ? error
          : new ServerSupervisorError(SERVER_START_ERROR.startFailed);
      })
      .finally(() => {
        startPromise = null;
      });
    return startPromise;
  }

  /**
   *  @param {{ between?: boolean, reason?: "quit" | "restart" }} [options]
   *  @returns {Promise<void>} */
  function stop({ between = false, reason = STOP_REASON.quit } = {}) {
    if (!between && restartPromise !== null && restartPhase === RESTART_PHASE.draining) {
      quitDuringRestart = true;
      return restartPromise.then(
        () => undefined,
        () => undefined
      );
    }
    if (stopPromise !== null) return stopPromise;
    stopIsFinal = !between;
    run.desired = false;
    run.connection = null;
    pendingDelay?.cancel();
    const running = run.current;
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
            reason: between ? STOP_REASON.restart : reason,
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
        if (run.current?.generation === running.generation) run.current = null;
        if (between && run.state.status === SERVER_STATUS.draining && !quitDuringRestart) {
          publish({
            status: SERVER_STATUS.restarting,
            restartAttempt: 0,
            reason: null,
            detail: null
          });
        }
      }
      await Promise.all([
        activeStart?.catch(() => undefined),
        activeRecovery?.catch(() => undefined)
      ]);
      if (!between)
        publish({ status: SERVER_STATUS.stopped, restartAttempt: 0, reason: null, detail: null });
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
      status: run.current !== null ? SERVER_STATUS.draining : SERVER_STATUS.restarting,
      restartAttempt: 0,
      reason: null,
      detail: null
    });
    restartPhase = RESTART_PHASE.draining;
    const restarting = (async () => {
      await stop({ between: true });
      if (quitDuringRestart) {
        publish({ status: SERVER_STATUS.stopped, restartAttempt: 0, reason: null, detail: null });
        return;
      }
      restartPhase = RESTART_PHASE.starting;
      await start();
    })();
    restartPromise = restarting;
    const clear = () => {
      if (restartPromise !== restarting) return;
      restartPromise = null;
      restartPhase = null;
      quitDuringRestart = false;
    };
    void restarting.then(clear, clear);
    return restarting;
  }

  /**
   *  @returns {Promise<Readonly<ProviderChange> | null>} */
  function credentialChanged() {
    const running = run.current;
    if (running === null || !run.desired) return Promise.resolve(null);
    return new Promise((resolve) => {
      running.providerWaiters.push(resolve);
      if (run.connection !== null) postCredentialChanged(running);
      else running.credentialChangeQueued = true;
    });
  }

  /** @param {boolean} asleep */
  function systemSleep(asleep) {
    if (run.connection !== null) run.current?.child.postMessage({ type: "system_sleep", asleep });
  }

  return Object.freeze({
    start,
    stop,
    restart,
    credentialChanged,
    systemSleep,
    getState: () => run.state,
    getConnection: () => run.connection
  });
}

module.exports = {
  createServerSupervisor,
  resolveDesktopDataRoot
};
