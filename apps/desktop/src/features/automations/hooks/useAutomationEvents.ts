import { retryableStatus } from "@arden-hq/std/retry";
import { useCallback, useRef, useState } from "react";
import { fetchInbox } from "@/actions/inbox-view";
import { refreshSessions } from "@/actions/session-roster";
import { decodeAutomationEvent, type AutomationEvent } from "@/api/automationEvents";
import { ApiError } from "@/api/core";
import { daemonClient } from "@/api/daemon";
import type { DaemonEvents } from "@/api/daemonEvents";
import { RecoveryDeadline, recoveryRetryDelay } from "@/lib/data/recoveryPolicy";
import { serviceBridge } from "@/lib/desktop/bridge";
import {
  openStreamsMayContinue,
  serviceLifecycle,
  waitForServiceReady,
  type DesktopStreamFailure
} from "@/lib/desktop/serviceLifecycle";
import { after, type Cancel } from "@/lib/dom/schedule";
import { userErrorText } from "@/lib/format/userErrorText";
import { useSubscription } from "@/lib/react/useSubscription";
import { useStore } from "@/stores";
import { refreshPlanLimits } from "@/stores/plan-limits";
import { refreshQuestions } from "@/stores/questions";
import { sessionPages } from "@/stores/session-pages";
import {
  handleAutomationEvent,
  readActiveRunsSnapshot,
  StreamResyncError,
  syncActiveRunsSnapshot
} from "./automationEventProjection";

type EventPayload = Parameters<Parameters<DaemonEvents["onData"]>[0]>[0];
const TIMERS = {
  schedule: ({ delayMs, onFire }: { delayMs: number; onFire: () => void }) =>
    after(delayMs, onFire),
  cancel: ({ timer }: { timer: Cancel }) => timer()
};

function waitUntil(
  signal: AbortSignal,
  subscribe: (done: () => void) => () => void
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let cleanup = () => {};
    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done, { once: true });
    cleanup = subscribe(done);
    if (settled || signal.aborted) done();
  });
}

function connectOnce(
  desktopEvents: DaemonEvents,
  signal: AbortSignal,
  getAfterSeq: () => number | undefined,
  onConnect: () => Promise<void>,
  onHealthy: () => void,
  onEvent: (event: AutomationEvent) => boolean
): Promise<DesktopStreamFailure | undefined> {
  return new Promise((resolve) => {
    let id: string | undefined;
    let closed = false;
    let initialized = false;
    let connecting = false;
    let buffered: AutomationEvent[] = [];
    let early: EventPayload[] = [];
    let watchdog: Cancel | undefined;
    let unsub = () => {};
    const finish = (failure?: DesktopStreamFailure) => {
      if (closed) return;
      closed = true;
      unsub();
      watchdog?.();
      signal.removeEventListener("abort", abort);
      if (id !== undefined) void desktopEvents.disconnect(id).catch(() => {});
      resolve(failure);
    };
    const abort = () => finish();
    const bump = () => {
      watchdog?.();
      watchdog = after(15_000, () =>
        finish({ kind: "transport", message: "Update stream stopped responding" })
      );
    };
    const receive = (payload: EventPayload) => {
      if (closed) return;
      if (id === undefined) return void early.push(payload);
      if (payload.connectionId !== id) return;
      if (payload.failure !== undefined) return finish(payload.failure);
      if (payload.closed)
        return finish({ kind: "transport", message: payload.reason ?? "Update stream closed" });
      if (payload.connected && !connecting) {
        connecting = true;
        void Promise.resolve()
          .then(onConnect)
          .then(
            () => {
              if (closed) return;
              initialized = true;
              onHealthy();
              bump();
              try {
                for (const event of buffered) if (!onEvent(event)) break;
                buffered = [];
              } catch (cause) {
                finish({ kind: "protocol", message: userErrorText(cause) });
              }
            },
            (cause: unknown) =>
              finish(
                cause instanceof ApiError
                  ? {
                      kind: "http",
                      status: cause.status,
                      retryable: cause.status === 0 || retryableStatus(cause.status),
                      message: cause.message
                    }
                  : { kind: "protocol", message: userErrorText(cause) }
              )
          );
      }
      try {
        for (const raw of payload.events ?? []) {
          const event = decodeAutomationEvent(raw);
          if (initialized) {
            bump();
            if (!onEvent(event)) break;
          } else buffered.push(event);
        }
      } catch (cause) {
        finish({ kind: "protocol", message: userErrorText(cause) });
      }
    };
    if (signal.aborted) return finish();
    signal.addEventListener("abort", abort, { once: true });
    try {
      unsub = desktopEvents.onData(receive);
    } catch (cause) {
      return finish({ kind: "transport", message: userErrorText(cause) });
    }
    bump();
    void Promise.resolve()
      .then(() => desktopEvents.connectAutomation(getAfterSeq()))
      .then(
        (connId) => {
          if (closed) return void desktopEvents.disconnect(connId).catch(() => {});
          id = connId;
          for (const p of early) receive(p);
          early = [];
        },
        (cause: unknown) => finish({ kind: "transport", message: userErrorText(cause) })
      );
  });
}

function shouldApplyAfterSnapshot(event: AutomationEvent): boolean {
  return (
    !("replay" in event && event.replay) ||
    (event.type !== "session_created" &&
      event.type !== "session_activity" &&
      event.type !== "session_blocking_work")
  );
}

async function runStreamLoop(
  desktopEvents: DaemonEvents,
  signal: AbortSignal,
  getAfterSeq: () => number | undefined,
  onConnecting: () => void,
  onConnect: () => Promise<void>,
  onHealthy: () => void,
  onEvent: (event: AutomationEvent) => boolean,
  onError: (kind: "transient" | "unavailable" | "invalid", message: string) => void
): Promise<void> {
  let budget: RecoveryDeadline<Cancel> | undefined;
  let episode = new AbortController();
  let expired = false;
  let attempt = 0;
  let attemptedRev: number | undefined;
  let singleProbe = false;
  let active: AbortController | undefined;
  const arm = () =>
    budget?.arm({
      suspended: serviceLifecycle.getSnapshot()?.suspended ?? false,
      settled: expired,
      onExpire: () => {
        expired = true;
        episode.abort();
      }
    });
  const beginEpisode = () => {
    if (budget) return;
    budget = new RecoveryDeadline({
      timers: TIMERS,
      now: () => performance.now(),
      suspended: serviceLifecycle.getSnapshot()?.suspended ?? false
    });
    arm();
  };
  const stop = () => {
    episode.abort();
    active?.abort();
  };
  signal.addEventListener("abort", stop, { once: true });
  const unsub = serviceLifecycle.subscribe(() => {
    arm();
    if (!openStreamsMayContinue(serviceLifecycle.getSnapshot())) active?.abort();
  });
  try {
    while (!signal.aborted) {
      beginEpisode();
      try {
        await waitForServiceReady({ signal: episode.signal, lifecycle: serviceLifecycle });
        if (attempt > 0 && serviceLifecycle.getSnapshot()?.revision === attemptedRev) {
          await waitUntil(episode.signal, (done) => {
            const cancelTimer = after(recoveryRetryDelay(attempt - 1), done);
            const unsubRetry = serviceLifecycle.subscribe(done);
            return () => {
              cancelTimer();
              unsubRetry();
            };
          });
          await waitForServiceReady({ signal: episode.signal, lifecycle: serviceLifecycle });
        }
        if (signal.aborted) break;
        if (episode.signal.aborted) throw episode.signal.reason;
        attemptedRev = serviceLifecycle.getSnapshot()?.revision;
        onConnecting();
        active = new AbortController();
        const abortAttempt = () => active?.abort();
        episode.signal.addEventListener("abort", abortAttempt, { once: true });
        const outcome = await connectOnce(
          desktopEvents,
          active.signal,
          getAfterSeq,
          onConnect,
          () => {
            singleProbe = false;
            onHealthy();
            budget?.cancel();
            budget = undefined;
            attempt = 0;
          },
          onEvent
        );
        episode.signal.removeEventListener("abort", abortAttempt);
        active = undefined;
        if (signal.aborted) break;
        if (outcome?.kind === "protocol" || (outcome?.kind === "http" && !outcome.retryable)) {
          onError("invalid", outcome.message);
          return;
        }
        beginEpisode();
        attempt += 1;
        if (singleProbe) {
          expired = true;
          episode.abort();
        }
        if (!expired) onError("transient", outcome?.message ?? "Reconnecting…");
      } catch (cause) {
        if (signal.aborted) break;
        if (!expired && serviceLifecycle.getSnapshot()?.status !== "failed") {
          onError("invalid", userErrorText(cause));
          return;
        }
      }
      if (expired || serviceLifecycle.getSnapshot()?.status === "failed") {
        onError("unavailable", "Updates are unavailable.");
        const afterRev = serviceLifecycle.getSnapshot()?.revision ?? -1;
        await waitUntil(signal, (done) => {
          const check = () => {
            const s = serviceLifecycle.getSnapshot();
            if (s && s.revision > afterRev && s.status === "ready" && !s.suspended) done();
          };
          const u = serviceLifecycle.subscribe(check);
          check();
          return u;
        });
        if (signal.aborted) break;
        expired = false;
        singleProbe = true;
        episode = new AbortController();
        budget?.cancel();
        budget = undefined;
        attempt = 0;
      }
    }
  } finally {
    unsub();
    signal.removeEventListener("abort", stop);
    stop();
    budget?.cancel();
  }
}

export function useAutomationEvents(): () => void {
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const cursorRef = useRef<number | undefined>(undefined);
  const permanentFailureRef = useRef(false);
  const resyncFailuresRef = useRef(0);

  useSubscription(() => {
    const desktopEvents = daemonClient().events;
    if (permanentFailureRef.current) return;
    const controller = new AbortController();
    let disposed = false;
    let restartingAfterReset = false;
    let chain: Promise<void> = Promise.resolve();
    let failed = false;
    let cancelResyncRetry: Cancel | undefined;
    const store = () => useStore.getState();

    const enqueue = (event: AutomationEvent) => {
      if (failed) return;
      chain = chain.then(async () => {
        if (shouldApplyAfterSnapshot(event)) await handleAutomationEvent(event);
        if (restartingAfterReset) return;
        let seq: number | undefined;
        if (event.type === "stream_keepalive") seq = event.latest_seq;
        else if (event.type !== "session_run_activity") seq = event.seq;
        if (seq !== undefined)
          cursorRef.current =
            event.type === "stream_reset" ? seq : Math.max(cursorRef.current ?? 0, seq);
      });
      void chain.catch((error: unknown) => {
        if (failed) return;
        failed = true;
        if (disposed) return;
        if (error instanceof StreamResyncError) {
          console.warn("[arden] Global update resync failed; retrying", error);
          store().automationStreamStale();
          controller.abort();
          cancelResyncRetry = after(recoveryRetryDelay(resyncFailuresRef.current), () =>
            setReconnectNonce((n) => n + 1)
          );
          resyncFailuresRef.current += 1;
          return;
        }
        permanentFailureRef.current = true;
        console.error("[arden] Global update projection failed", error);
        store().automationStreamFailed("Updates couldn’t be read.");
        controller.abort();
      });
    };

    const onConnect = async () => {
      await chain;
      const [activeRuns] = await Promise.all([
        readActiveRunsSnapshot(),
        refreshSessions(),
        sessionPages.refreshObserved(),
        fetchInbox(),
        refreshQuestions(),
        refreshPlanLimits()
      ]);
      if (activeRuns !== null) syncActiveRunsSnapshot(activeRuns);
    };

    const onEvent = (event: AutomationEvent): boolean => {
      if (restartingAfterReset) return false;
      if (event.type === "stream_reset") {
        restartingAfterReset = true;
        enqueue(event);
        void chain.then(
          () => {
            if (disposed) return;
            resyncFailuresRef.current = 0;
            cursorRef.current = event.seq;
            controller.abort();
            setReconnectNonce((n) => n + 1);
          },
          () => {}
        );
        return false;
      }
      enqueue(event);
      return true;
    };

    const reportError = (kind: "transient" | "unavailable" | "invalid", message: string) => {
      if (disposed) return;
      if (kind === "invalid") {
        permanentFailureRef.current = true;
        console.error("[arden] Global update stream failed", message);
        store().automationStreamFailed("Updates couldn’t be read.");
      } else if (kind === "unavailable") {
        store().automationStreamFailed("Updates are unavailable.");
      } else {
        store().automationStreamStale();
      }
    };

    void runStreamLoop(
      desktopEvents,
      controller.signal,
      () => cursorRef.current,
      () => store().automationStreamConnecting(),
      onConnect,
      () => {
        if (!disposed) store().automationStreamConnected();
      },
      onEvent,
      reportError
    );

    return () => {
      disposed = true;
      cancelResyncRetry?.();
      controller.abort();
      store().automationStreamIdle();
    };
  }, [reconnectNonce]);

  return useCallback(() => {
    permanentFailureRef.current = false;
    setReconnectNonce((n) => n + 1);
    if (serviceLifecycle.getSnapshot()?.status === "failed") {
      void serviceBridge()
        .restart()
        .catch((error: unknown) => console.error("[arden] Local service retry failed", error));
    }
  }, []);
}
