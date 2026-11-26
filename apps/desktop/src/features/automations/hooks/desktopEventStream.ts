import { ApiError } from "@/api/core";
import { retryableStatus } from "@arden-hq/std/retry";
import type { DaemonEvents } from "@/api/daemonEvents";
import { decodeAutomationEvent, type AutomationEvent } from "@/api/automationEvents";
import { RecoveryDeadline, recoveryRetryDelay } from "@/lib/data/recoveryPolicy";
import { after, type Cancel } from "@/lib/dom/schedule";
import {
  openStreamsMayContinue,
  serviceLifecycle,
  waitForServiceReady,
  type DesktopStreamFailure,
  type ServiceLifecycle,
  DESKTOP_STREAM_FAILURE_KIND
} from "@/lib/desktop/serviceLifecycle";
import { userErrorText } from "@/lib/format/userErrorText";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

type DesktopAutomationEventsBridge = Pick<
  DaemonEvents,
  "connectAutomation" | "disconnect" | "onData"
>;
interface Timers {
  readonly schedule: (options: { delayMs: number; onFire: () => void }) => Cancel;
  readonly cancel: (options: { timer: Cancel }) => void;
}
export interface DesktopAutomationEventStreamLoopOptions {
  readonly desktopEvents: DesktopAutomationEventsBridge;
  readonly signal: AbortSignal;
  readonly getAfterSeq: () => number | undefined;
  readonly onConnecting: () => void;
  readonly onConnect: () => void | Promise<void>;
  readonly onEvent: (event: AutomationEvent) => boolean | void;
  readonly onError: (issue: {
    kind: "transient" | "unavailable" | "invalid";
    message: string;
  }) => void;
  readonly onHealthy?: () => void;
  readonly lifecycle?: ServiceLifecycle;
  readonly timers?: Timers;
  readonly now?: () => number;
}
const timersDefault: Timers = {
  schedule: ({ delayMs, onFire }) => after(delayMs, onFire),
  cancel: ({ timer }) => timer()
};

export async function runDesktopAutomationEventStreamLoop({
  desktopEvents,
  signal,
  getAfterSeq,
  onConnecting,
  onConnect,
  onEvent,
  onError,
  onHealthy = () => {},
  lifecycle = serviceLifecycle,
  timers = timersDefault,
  now = () => performance.now()
}: DesktopAutomationEventStreamLoopOptions): Promise<void> {
  let budget: RecoveryDeadline<Cancel> | undefined;
  let episode = new AbortController();
  let expired = false;
  let attempt = 0;
  let attemptedRevision: number | undefined;
  let singleProbe = false;
  let active: AbortController | undefined;
  const armDeadline = (): void => {
    if (budget === undefined) return;
    budget.arm({
      suspended: lifecycle.getSnapshot()?.suspended ?? false,
      settled: expired,
      onExpire: () => {
        expired = true;
        episode.abort();
      }
    });
  };
  const beginEpisode = (): void => {
    if (budget !== undefined) return;
    budget = new RecoveryDeadline({
      timers,
      now,
      suspended: lifecycle.getSnapshot()?.suspended ?? false
    });
    armDeadline();
  };
  const stop = (): void => {
    episode.abort();
    active?.abort();
  };
  signal.addEventListener("abort", stop, { once: true });
  const unsubscribe = lifecycle.subscribe(() => {
    armDeadline();
    if (!openStreamsMayContinue(lifecycle.getSnapshot())) active?.abort();
  });
  try {
    while (!signal.aborted) {
      beginEpisode();
      try {
        await waitForServiceReady({ signal: episode.signal, lifecycle });
        if (attempt > 0 && lifecycle.getSnapshot()?.revision === attemptedRevision) {
          await waitForRetry({
            signal: episode.signal,
            lifecycle,
            timers,
            delayMs: recoveryRetryDelay(attempt - 1)
          });
          await waitForServiceReady({ signal: episode.signal, lifecycle });
        }
        if (signal.aborted) break;
        if (episode.signal.aborted) throw episode.signal.reason;
        attemptedRevision = lifecycle.getSnapshot()?.revision;
        onConnecting();
        active = new AbortController();
        const abortAttempt = (): void => active?.abort();
        episode.signal.addEventListener("abort", abortAttempt, { once: true });
        const outcome = await connectOnce({
          desktopEvents,
          signal: active.signal,
          getAfterSeq,
          onEvent,
          timers,
          onConnect,
          onHealthy: () => {
            singleProbe = false;
            onHealthy();
            budget?.cancel();
            budget = undefined;
            attempt = 0;
          }
        });
        episode.signal.removeEventListener("abort", abortAttempt);
        active = undefined;
        if (signal.aborted) break;
        if (
          outcome?.kind === DESKTOP_STREAM_FAILURE_KIND.protocol ||
          (outcome?.kind === DESKTOP_STREAM_FAILURE_KIND.http && !outcome.retryable)
        ) {
          onError({ kind: "invalid", message: outcome.message });
          return;
        }
        beginEpisode();
        attempt += 1;
        if (singleProbe) {
          expired = true;
          episode.abort();
        }
        if (!expired) onError({ kind: "transient", message: outcome?.message ?? "Reconnecting…" });
      } catch (cause) {
        if (signal.aborted) break;
        if (!expired && lifecycle.getSnapshot()?.status !== SERVICE_STATUS.failed) {
          onError({ kind: "invalid", message: userErrorText(cause) });
          return;
        }
      }
      if (expired || lifecycle.getSnapshot()?.status === SERVICE_STATUS.failed) {
        onError({ kind: "unavailable", message: "Updates are unavailable." });
        const afterRevision = lifecycle.getSnapshot()?.revision ?? -1;
        await waitForNewReady({ lifecycle, signal, afterRevision });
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
    unsubscribe();
    signal.removeEventListener("abort", stop);
    stop();
    budget?.cancel();
  }
}

function waitForNewReady({
  lifecycle,
  signal,
  afterRevision
}: {
  lifecycle: ServiceLifecycle;
  signal: AbortSignal;
  afterRevision: number;
}): Promise<void> {
  return new Promise((resolve) => {
    let unsubscribe = (): void => {};
    let settled = false;
    const finish = (): void => {
      settled = true;
      unsubscribe();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const check = (): void => {
      const state = lifecycle.getSnapshot();
      if (
        signal.aborted ||
        (state !== undefined &&
          state.revision > afterRevision &&
          state.status === SERVICE_STATUS.ready &&
          !state.suspended)
      )
        finish();
    };
    signal.addEventListener("abort", finish, { once: true });
    unsubscribe = lifecycle.subscribe(check);
    if (settled) unsubscribe();
    else check();
  });
}

function waitForRetry({
  signal,
  lifecycle,
  timers,
  delayMs
}: {
  signal: AbortSignal;
  lifecycle: ServiceLifecycle;
  timers: Timers;
  delayMs: number;
}): Promise<void> {
  return new Promise((resolve) => {
    let unsubscribe = (): void => {};
    const finish = (): void => {
      timers.cancel({ timer });
      unsubscribe();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = timers.schedule({ delayMs, onFire: finish });
    unsubscribe = lifecycle.subscribe(finish);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

function connectOnce({
  desktopEvents,
  signal,
  getAfterSeq,
  onConnect,
  onHealthy,
  onEvent,
  timers
}: {
  desktopEvents: DesktopAutomationEventsBridge;
  signal: AbortSignal;
  getAfterSeq: () => number | undefined;
  onConnect: () => void | Promise<void>;
  onHealthy: () => void;
  onEvent: (event: AutomationEvent) => boolean | void;
  timers: Timers;
}): Promise<DesktopStreamFailure | undefined> {
  return new Promise((resolve) => {
    let id: string | undefined;
    let closed = false;
    let initialized = false;
    let connecting = false;
    let buffered: AutomationEvent[] = [];
    let early: Parameters<Parameters<DesktopAutomationEventsBridge["onData"]>[0]>[0][] = [];
    let watchdog: Cancel | undefined;
    let unsubscribe = (): void => {};
    const finish = (failure?: DesktopStreamFailure): void => {
      if (closed) return;
      closed = true;
      unsubscribe();
      if (watchdog !== undefined) timers.cancel({ timer: watchdog });
      signal.removeEventListener("abort", abort);
      if (id !== undefined) void desktopEvents.disconnect(id).catch(() => {});
      resolve(failure);
    };
    const abort = (): void => finish();
    const bump = (): void => {
      if (watchdog !== undefined) timers.cancel({ timer: watchdog });
      watchdog = timers.schedule({
        delayMs: 15_000,
        onFire: () => finish({ kind: "transport", message: "Update stream stopped responding" })
      });
    };
    const receive = (
      payload: Parameters<Parameters<DesktopAutomationEventsBridge["onData"]>[0]>[0]
    ): void => {
      if (closed) return;
      if (id === undefined) {
        early.push(payload);
        return;
      }
      if (payload.connectionId !== id) return;
      if (payload.failure !== undefined) {
        finish(payload.failure);
        return;
      }
      if (payload.closed) {
        finish({ kind: "transport", message: payload.reason ?? "Update stream closed" });
        return;
      }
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
                for (const event of buffered) if (onEvent(event) === false) break;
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
            if (onEvent(event) === false) break;
          } else buffered.push(event);
        }
      } catch (cause) {
        finish({ kind: "protocol", message: userErrorText(cause) });
      }
    };
    if (signal.aborted) {
      finish();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    try {
      unsubscribe = desktopEvents.onData(receive);
    } catch (cause) {
      finish({ kind: "transport", message: userErrorText(cause) });
      return;
    }
    bump();
    void Promise.resolve()
      .then(() => desktopEvents.connectAutomation(getAfterSeq()))
      .then(
        (connectionId) => {
          if (closed) {
            void desktopEvents.disconnect(connectionId).catch(() => {});
            return;
          }
          id = connectionId;
          for (const payload of early) receive(payload);
          early = [];
        },
        (cause: unknown) => finish({ kind: "transport", message: userErrorText(cause) })
      );
  });
}
