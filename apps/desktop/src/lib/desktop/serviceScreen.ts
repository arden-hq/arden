import { useRef, useSyncExternalStore } from "react";
import { useMirror } from "@/lib/react/useMirror";
import {
  serviceLifecycle,
  type ServiceLifecycle,
  type ServiceLifecycleState,
  type ServiceMigration
} from "@/lib/desktop/serviceLifecycle";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";
import type { ValueTable } from "@/lib/valueTable";

export type ServiceFailureReason = NonNullable<ServiceLifecycleState["reason"]>;

export const SERVICE_FAILURE_REASON: ValueTable<ServiceFailureReason> = {
  startFailed: "start_failed",
  startTimeout: "start_timeout",
  crashed: "crashed",
  storageFailed: "storage_failed",
  dataNewer: "data_newer",
  schemaConvertFailed: "schema_convert_failed",
  incompatibleDaemon: "incompatible_daemon"
};

export const RESTART_ATTEMPTS = 3;

export interface ServiceFailure {
  readonly reason: ServiceFailureReason;
  readonly detail: string | undefined;
  readonly restartAttempt: number;
  readonly at: number;
}

export const SERVICE_SCREEN_KIND = {
  none: "none",
  cantStart: "cant-start",
  outage: "outage",
  back: "back",
  updating: "updating"
} as const;

export const SERVICE_OUTAGE_PHASE = {
  stopped: "stopped",
  restarting: "restarting",
  gaveup: "gaveup"
} as const;
type ServiceOutagePhase = (typeof SERVICE_OUTAGE_PHASE)[keyof typeof SERVICE_OUTAGE_PHASE];

export type ServiceScreen =
  | { readonly kind: typeof SERVICE_SCREEN_KIND.none }
  | {
      readonly kind: typeof SERVICE_SCREEN_KIND.cantStart;
      readonly failure: ServiceFailure;
      readonly retrying: boolean;
      readonly attempt: number;
    }
  | {
      readonly kind: typeof SERVICE_SCREEN_KIND.outage;
      readonly phase: ServiceOutagePhase;
      readonly failure: ServiceFailure | undefined;
      readonly attempt: number;
    }
  | { readonly kind: typeof SERVICE_SCREEN_KIND.back }
  | { readonly kind: typeof SERVICE_SCREEN_KIND.updating; readonly migration: ServiceMigration };

interface ServiceScreenMemory {
  readonly seenReady: boolean;
  readonly screen: ServiceScreen;
}

const INITIAL_SERVICE_SCREEN: ServiceScreenMemory = {
  seenReady: false,
  screen: { kind: "none" }
};

function isWindowReason(reason: ServiceFailureReason): boolean {
  switch (reason) {
    case SERVICE_FAILURE_REASON.storageFailed:
    case SERVICE_FAILURE_REASON.dataNewer:
    case SERVICE_FAILURE_REASON.schemaConvertFailed:
    case SERVICE_FAILURE_REASON.incompatibleDaemon:
      return true;
    case SERVICE_FAILURE_REASON.startFailed:
    case SERVICE_FAILURE_REASON.startTimeout:
    case SERVICE_FAILURE_REASON.crashed:
      return false;
  }
}

function advanceServiceScreen(
  memory: ServiceScreenMemory,
  state: ServiceLifecycleState | undefined,
  { now = Date.now }: { readonly now?: () => number } = {}
): ServiceScreenMemory {
  if (state === undefined || state.suspended || state.revision === 0) return memory;
  const previous = memory.screen;
  const next = nextMemory(memory, state, now);
  return next.seenReady === memory.seenReady && sameScreen(next.screen, previous) ? memory : next;
}

function nextMemory(
  memory: ServiceScreenMemory,
  state: ServiceLifecycleState,
  now: () => number
): ServiceScreenMemory {
  const previous = memory.screen;
  const failureOf = (reason: ServiceFailureReason): ServiceFailure => ({
    reason,
    detail: state.detail ?? undefined,
    restartAttempt: state.restartAttempt,
    at: now()
  });
  switch (state.status) {
    case SERVICE_STATUS.ready:
      return {
        seenReady: true,
        screen:
          previous.kind === SERVICE_SCREEN_KIND.outage || previous.kind === SERVICE_SCREEN_KIND.back
            ? { kind: "back" }
            : NONE
      };
    case SERVICE_STATUS.failed: {
      const failure = failureOf(state.reason ?? "start_failed");
      if (
        !memory.seenReady ||
        isWindowReason(failure.reason) ||
        previous.kind === SERVICE_SCREEN_KIND.cantStart
      )
        return {
          ...memory,
          screen: { kind: "cant-start", failure, retrying: false, attempt: state.restartAttempt }
        };
      return {
        ...memory,
        screen: { kind: "outage", phase: "gaveup", failure, attempt: state.restartAttempt }
      };
    }
    case SERVICE_STATUS.stopped: {
      if (previous.kind === SERVICE_SCREEN_KIND.cantStart)
        return { ...memory, screen: { ...previous, retrying: false } };
      if (!memory.seenReady)
        return {
          ...memory,
          screen: {
            kind: "cant-start",
            failure: failureOf("start_failed"),
            retrying: false,
            attempt: 0
          }
        };
      return {
        ...memory,
        screen: {
          kind: "outage",
          phase: "stopped",
          failure: previous.kind === SERVICE_SCREEN_KIND.outage ? previous.failure : undefined,
          attempt: 0
        }
      };
    }
    case SERVICE_STATUS.starting:
    case SERVICE_STATUS.restarting:
    case SERVICE_STATUS.draining: {
      if (state.status !== SERVICE_STATUS.draining && state.migration !== null)
        return { ...memory, screen: { kind: "updating", migration: state.migration } };
      if (previous.kind === SERVICE_SCREEN_KIND.cantStart)
        return {
          ...memory,
          screen: {
            kind: "cant-start",
            failure: state.reason === null ? previous.failure : failureOf(state.reason),
            retrying: true,
            attempt: state.restartAttempt
          }
        };
      if (previous.kind === SERVICE_SCREEN_KIND.outage)
        return {
          ...memory,
          screen: {
            kind: "outage",
            phase: "restarting",
            failure: previous.failure,
            attempt: state.restartAttempt
          }
        };
      if (state.status === SERVICE_STATUS.restarting && state.restartAttempt > 0) {
        const failure = failureOf(state.reason ?? "crashed");
        return {
          ...memory,
          screen: memory.seenReady
            ? { kind: "outage", phase: "restarting", failure, attempt: state.restartAttempt }
            : { kind: "cant-start", failure, retrying: true, attempt: state.restartAttempt }
        };
      }
      return { ...memory, screen: previous.kind === SERVICE_SCREEN_KIND.back ? previous : NONE };
    }
  }
}

const NONE: ServiceScreen = { kind: "none" };

function sameScreen(a: ServiceScreen, b: ServiceScreen): boolean {
  const strip = (screen: ServiceScreen): unknown =>
    "failure" in screen && screen.failure !== undefined
      ? { ...screen, failure: { ...screen.failure, at: 0 } }
      : screen;
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

function serviceOutage(screen: ServiceScreen): boolean {
  return (
    screen.kind === SERVICE_SCREEN_KIND.outage || screen.kind === SERVICE_SCREEN_KIND.cantStart
  );
}

interface ServiceScreenStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ServiceScreen;
  readonly settleBack: () => void;
}

function createServiceScreenStore({
  lifecycle
}: {
  readonly lifecycle: ServiceLifecycle;
}): ServiceScreenStore {
  let memory = INITIAL_SERVICE_SCREEN;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: ServiceScreenMemory): void => {
    if (next === memory) return;
    memory = next;
    for (const listener of [...listeners]) listener();
  };
  const sync = (): void => publish(advanceServiceScreen(memory, lifecycle.getSnapshot()));
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      if (stop === undefined) {
        stop = lifecycle.subscribe(sync);
        sync();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size !== 0) return;
        stop?.();
        stop = undefined;
      };
    },
    getSnapshot: () => memory.screen,
    settleBack: () => {
      if (memory.screen.kind === SERVICE_SCREEN_KIND.back) publish({ ...memory, screen: NONE });
    }
  };
}

export const serviceScreenStore: ServiceScreenStore = createServiceScreenStore({
  lifecycle: serviceLifecycle
});

export function useServiceScreen(): ServiceScreen {
  return useSyncExternalStore(serviceScreenStore.subscribe, serviceScreenStore.getSnapshot);
}

export function useServiceOutage(): boolean {
  return serviceOutage(useServiceScreen());
}

export function useHeldForOutage({
  failed,
  retry
}: {
  readonly failed: boolean;
  readonly retry: () => void;
}): boolean {
  const outage = useServiceOutage();
  const wasOutage = useRef(outage);
  useMirror(
    outage,
    (down) => {
      if (wasOutage.current && !down && failed) retry();
      wasOutage.current = down;
    },
    { restartOn: [failed, retry] }
  );
  return outage && failed;
}

export const PROBLEM_REPORT_EVENT = "arden:report-problem";

export interface ReportedProblem {
  readonly reason: string;
  readonly detail: string;
}

export function openProblemReport(problem?: ReportedProblem): void {
  window.dispatchEvent(new CustomEvent(PROBLEM_REPORT_EVENT, { detail: problem }));
}
