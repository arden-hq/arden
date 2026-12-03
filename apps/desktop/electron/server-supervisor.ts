import { createDaemonLog } from "./daemon-log.cjs";
import { launchDaemon } from "./daemon-launch.cjs";
import { createRequestRelay } from "./daemon-request-relay.cjs";
import type { ProviderChange } from "./daemon-messages.cjs";

function awaitDaemonExit({
  running,
  graceMs,
  log
}: {
  running: { generation: number; child: { kill(): unknown }; exitPromise: Promise<void> };
  graceMs: number;
  log: (event: Record<string, unknown>) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const killTimer = setTimeout(() => {
      log({ source: "supervisor", event: "stop_forced", generation: running.generation });
      running.child.kill();
    }, graceMs);
    running.exitPromise.then(
      () => {
        clearTimeout(killTimer);
        resolve();
      },
      (cause) => {
        clearTimeout(killTimer);
        reject(cause);
      }
    );
  });
}
import {
  ServerSupervisorError,
  prepareDatabaseFile,
  resolveDesktopDataRoot,
  resolveSupervisorOptions,
  type RunningDaemon,
  type ServerConnection,
  type ServerState,
  type ServerSupervisorOptions,
  type StopReason
} from "./server-supervisor-config.ts";
import { fieldOf } from "./unknown.cjs";
import { ladderDelayMs } from "./vendor/std.cjs";

export { resolveDesktopDataRoot };

const DEFAULT_RESTART_DELAYS_MS = Object.freeze([250, 1_000, 3_000]);
const STOP_TIMEOUT_MS = 6_000;
const STABLE_UPTIME_MS = 30_000;
const FINAL_LAUNCH_FAILURES: ReadonlySet<string> = new Set(["data_newer", "schema_convert_failed"]);
const STOPPED = Symbol("stopped");

export interface ServerSupervisor {
  readonly start: () => Promise<Readonly<ServerState>>;
  readonly stop: (options?: {
    between?: boolean;
    reason?: StopReason | undefined;
  }) => Promise<void>;
  readonly restart: () => Promise<void>;
  readonly credentialChanged: () => Promise<Readonly<ProviderChange> | null>;
  readonly systemSleep: (asleep: boolean) => void;
  readonly getState: () => Readonly<ServerState>;
  readonly getConnection: () => Readonly<ServerConnection> | null;
}

export function createServerSupervisor(options?: ServerSupervisorOptions): ServerSupervisor {
  const {
    daemon,
    onStateChange,
    onOperationalEvent,
    onProviderChange,
    onKeepAwake,
    onLoginPath,
    onComputerCursor,
    onStartupPhase,
    credentialBroker,
    credentialVault,
    googleOAuthClient,
    browserBroker,
    logPath
  } = resolveSupervisorOptions(options);
  const daemonLog = createDaemonLog({ filePath: logPath });
  const relay = createRequestRelay({ credentialBroker, credentialVault, browserBroker });
  const announcedOperationalKeys = new Set<string>();
  const run: {
    desired: boolean;
    generation: number;
    readyAt: number | null;
    current: RunningDaemon | null;
    connection: Readonly<ServerConnection> | null;
    state: Readonly<ServerState>;
  } = {
    desired: false,
    generation: 0,
    readyAt: null,
    current: null,
    connection: null,
    state: Object.freeze({
      status: "stopped",
      restartAttempt: 0,
      reason: null,
      detail: null
    })
  };

  let consecutiveRapidCrashes = 0;

  let startPromise: Promise<Readonly<ServerState>> | null = null;
  let recoveryPromise: Promise<unknown> | null = null;
  let stopPromise: Promise<void> | null = null;
  let restartPromise: Promise<void> | null = null;
  let restartPhase: "draining" | "starting" | null = null;
  let quitDuringRestart = false;
  let stopIsFinal = false;
  let pendingDelay: { cancel(): void } | null = null;

  function publish(next: ServerState): void {
    run.state = Object.freeze({ ...next });
    daemonLog.append({ source: "supervisor", event: "state", ...run.state });
    try {
      onStateChange(run.state);
    } catch {}
  }

  function failState(attempt: number, reason: string, detail: string | null = null): void {
    run.connection = null;
    publish({ status: "failed", restartAttempt: attempt, reason, detail });
  }

  function settleProviderWaiters(
    running: RunningDaemon,
    change: Readonly<ProviderChange> | null
  ): void {
    const waiters = running.providerWaiters.splice(0);
    for (const resolve of waiters) resolve(change);
  }

  function postCredentialChanged(running: RunningDaemon): void {
    try {
      running.child.postMessage({ type: "credential_changed" });
    } catch {
      settleProviderWaiters(running, null);
    }
  }

  function endKeySessions(): void {
    const vault = credentialVault as { endAllKeySessions?: unknown } | null;
    if (vault !== null && typeof vault.endAllKeySessions === "function") vault.endAllKeySessions();
  }

  function waitForRestart(delayMs: number): Promise<boolean> {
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

  const launchOnce = (attempt: number) =>
    launchDaemon(
      {
        run,
        daemon,
        daemonLog,
        hooks: {
          onKeepAwake,
          onLoginPath,
          onComputerCursor,
          onOperationalEvent,
          onProviderChange,
          onStartupPhase
        },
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

  async function runUntilReady(
    attempt: number,
    previousReason: string | null = null
  ): Promise<Readonly<ServerState>> {
    let nextAttempt = attempt;
    let reason = previousReason;
    let detail: string | null = null;

    while (run.desired) {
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

  function beginRecovery(attempt: number, reason: string): void {
    if (!run.desired || recoveryPromise !== null) return;
    run.connection = null;
    const rapid = run.readyAt !== null && performance.now() - run.readyAt < STABLE_UPTIME_MS;
    run.readyAt = null;
    consecutiveRapidCrashes = rapid
      ? Math.max(consecutiveRapidCrashes, run.state.restartAttempt) + 1
      : 0;
    const effectiveAttempt = rapid ? Math.max(attempt, consecutiveRapidCrashes) : attempt;
    recoveryPromise = runUntilReady(effectiveAttempt, reason)
      .catch((error) => {
        if (error !== STOPPED && run.state.status !== "failed") failState(effectiveAttempt, reason);
      })
      .finally(() => {
        recoveryPromise = null;
      });
  }

  function start(): Promise<Readonly<ServerState>> {
    if (run.connection !== null) return Promise.resolve(run.state);
    if (startPromise !== null) return startPromise;
    if (recoveryPromise !== null) return recoveryPromise.then(() => run.state);
    if (stopPromise !== null) return stopPromise.then(start);
    if (run.state.status === "failed") {
      return Promise.reject(new ServerSupervisorError(run.state.reason ?? "start_failed"));
    }

    run.desired = true;
    startPromise = prepareDatabaseFile(daemon.databasePath)
      .then(() => runUntilReady(0))
      .catch((error) => {
        if (error === STOPPED) throw new ServerSupervisorError("stopped");
        if (run.state.status !== "failed") failState(0, "start_failed");
        throw error instanceof ServerSupervisorError
          ? error
          : new ServerSupervisorError("start_failed");
      })
      .finally(() => {
        startPromise = null;
      });
    return startPromise;
  }

  function stop({
    between = false,
    reason = "quit"
  }: { between?: boolean; reason?: StopReason | undefined } = {}): Promise<void> {
    if (!between && restartPromise !== null && restartPhase === "draining") {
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
        if (run.current?.generation === running.generation) run.current = null;
        if (between && run.state.status === "draining" && !quitDuringRestart) {
          publish({
            status: "restarting",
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
      if (!between) {
        consecutiveRapidCrashes = 0;
        run.readyAt = null;
        publish({ status: "stopped", restartAttempt: 0, reason: null, detail: null });
      }
      await daemonLog.flush();
    })().finally(() => {
      stopPromise = null;
    });
    return stopPromise;
  }

  function restart(): Promise<void> {
    if (restartPromise !== null) return restartPromise;
    if (stopPromise !== null && stopIsFinal) return stopPromise;
    consecutiveRapidCrashes = 0;
    run.readyAt = null;
    publish({
      status: run.current !== null ? "draining" : "restarting",
      restartAttempt: 0,
      reason: null,
      detail: null
    });
    restartPhase = "draining";
    const restarting = (async () => {
      await stop({ between: true });
      if (quitDuringRestart) {
        publish({ status: "stopped", restartAttempt: 0, reason: null, detail: null });
        return;
      }
      restartPhase = "starting";
      await start();
    })();
    restartPromise = restarting;
    const clear = (): void => {
      if (restartPromise !== restarting) return;
      restartPromise = null;
      restartPhase = null;
      quitDuringRestart = false;
    };
    void restarting.then(clear, clear);
    return restarting;
  }

  function credentialChanged(): Promise<Readonly<ProviderChange> | null> {
    const running = run.current;
    if (running === null || !run.desired) return Promise.resolve(null);
    return new Promise((resolve) => {
      running.providerWaiters.push(resolve);
      if (run.connection !== null) postCredentialChanged(running);
      else running.credentialChangeQueued = true;
    });
  }

  function systemSleep(asleep: boolean): void {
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
