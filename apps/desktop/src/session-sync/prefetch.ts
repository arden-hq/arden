import { moduleState } from "@/lib/data/moduleState";
import { after, type Cancel } from "@/lib/dom/schedule";
import {
  acquireSessionSync,
  activeSessionSyncCount,
  getSessionSync,
  hasRetainedSessionSync
} from "@/session-sync/client";
import type { SessionSyncLease } from "@/session-sync/registry";
import type { SessionSyncState } from "@/session-sync/stateMachineTypes";
import { getState } from "@/stores";

const DEFAULT_HOVER_DELAY_MS = 60;
const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_TOTAL_LEASES = 3;

const noop: Cancel = () => {};

export interface SessionPrefetcherOptions<Content, Event> {
  readonly acquire: (sessionId: string) => SessionSyncLease<Content, Event>;
  readonly getActiveSessionId: () => string | null;
  readonly isLeased: (sessionId: string) => boolean;
  readonly isRetained: (sessionId: string) => boolean;
  readonly getActiveLeaseCount?: () => number;
  readonly schedule?: (ms: number, run: () => void) => Cancel;
  readonly hoverDelayMs?: number;
  readonly timeoutMs?: number;
  readonly maxConcurrent?: number;
  readonly maxTotalLeases?: number;
}

export interface SessionPrefetcher {
  readonly prefetch: (sessionId: string | null | undefined) => boolean;
  readonly schedule: (sessionId: string | null | undefined) => Cancel;
  readonly cancelScheduled: (sessionId?: string) => void;
  readonly cancelAll: (exceptSessionId?: string) => void;
  readonly activeCount: () => number;
  readonly dispose: () => void;
}

interface ScheduledPrefetch {
  readonly sessionId: string;
  readonly cancel: Cancel;
}

export function createSessionPrefetcher<Content, Event>({
  acquire,
  getActiveSessionId,
  isLeased,
  isRetained,
  getActiveLeaseCount,
  schedule = after,
  hoverDelayMs = DEFAULT_HOVER_DELAY_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxConcurrent = DEFAULT_MAX_CONCURRENT,
  maxTotalLeases = DEFAULT_MAX_TOTAL_LEASES
}: SessionPrefetcherOptions<Content, Event>): SessionPrefetcher {
  const inFlight = new Map<string, Cancel>();
  let scheduled: ScheduledPrefetch | undefined;

  const isSkippable = (sessionId: string): boolean =>
    sessionId === getActiveSessionId() ||
    inFlight.has(sessionId) ||
    isRetained(sessionId) ||
    isLeased(sessionId);

  const hasCapacity = (): boolean =>
    inFlight.size < maxConcurrent &&
    (getActiveLeaseCount === undefined || getActiveLeaseCount() < maxTotalLeases);

  const cancelScheduled = (sessionId?: string): void => {
    if (scheduled === undefined) return;
    if (sessionId !== undefined && scheduled.sessionId !== sessionId) return;
    scheduled.cancel();
  };

  const prefetch = (sessionId: string | null | undefined): boolean => {
    if (!sessionId) return false;
    if (scheduled?.sessionId === sessionId) cancelScheduled(sessionId);
    if (isSkippable(sessionId) || !hasCapacity()) return false;

    const lease = acquire(sessionId);
    let finished = false;
    let releaseQueued = false;
    let unsubscribe: (() => void) | undefined;
    let cancelTimeout: Cancel | undefined;

    const finish = (): void => {
      if (finished) return;
      finished = true;
      inFlight.delete(sessionId);
      cancelTimeout?.();
      cancelTimeout = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
      lease.release();
    };

    const handleState = (state: SessionSyncState<Content, Event>): void => {
      if (finished || releaseQueued || !isSettled(state)) return;
      releaseQueued = true;
      queueMicrotask(() => {
        if (!finished) finish();
      });
    };

    inFlight.set(sessionId, finish);
    cancelTimeout = schedule(timeoutMs, finish);
    unsubscribe = lease.sync.subscribe(() => {
      handleState(lease.sync.getSnapshot());
    });
    handleState(lease.sync.getSnapshot());
    return true;
  };

  const scheduleHover = (sessionId: string | null | undefined): Cancel => {
    cancelScheduled();
    if (!sessionId || isSkippable(sessionId)) return noop;
    let active = true;
    const cancelTimer = schedule(hoverDelayMs, () => {
      if (!active) return;
      active = false;
      if (scheduled === entry) scheduled = undefined;
      prefetch(sessionId);
    });
    const entry: ScheduledPrefetch = {
      sessionId,
      cancel: () => {
        if (!active) return;
        active = false;
        if (scheduled === entry) scheduled = undefined;
        cancelTimer();
      }
    };
    scheduled = entry;
    return entry.cancel;
  };

  const cancelAll = (exceptSessionId?: string): void => {
    cancelScheduled();
    for (const [id, cancel] of [...inFlight.entries()]) {
      if (exceptSessionId !== undefined && id === exceptSessionId) continue;
      cancel();
    }
  };

  const dispose = (): void => {
    cancelAll();
  };

  return {
    prefetch,
    schedule: scheduleHover,
    cancelScheduled,
    cancelAll,
    activeCount: () => inFlight.size,
    dispose
  };
}

function isSettled<Content, Event>(state: SessionSyncState<Content, Event>): boolean {
  return state.phase === "live" || state.phase === "failed" || state.phase === "closed";
}

const prefetcher = moduleState(
  () => {
    const instance = createSessionPrefetcher({
      acquire: (sessionId) => acquireSessionSync({ sessionId }),
      getActiveSessionId: () => getState().currentSessionId,
      isLeased: (sessionId) => getSessionSync({ sessionId }) !== undefined,
      isRetained: (sessionId) => hasRetainedSessionSync({ sessionId }),
      getActiveLeaseCount: activeSessionSyncCount
    });
    if (typeof window !== "undefined")
      window.addEventListener("beforeunload", instance.dispose, { once: true });
    return instance;
  },
  (instance) => {
    if (typeof window !== "undefined") window.removeEventListener("beforeunload", instance.dispose);
    instance.dispose();
  }
);

export function prefetchSession(sessionId: string | null | undefined): boolean {
  return prefetcher().prefetch(sessionId);
}

export function schedulePrefetchSession(sessionId: string | null | undefined): Cancel {
  return prefetcher().schedule(sessionId);
}

export function cancelScheduledPrefetch(sessionId?: string): void {
  prefetcher().cancelScheduled(sessionId);
}

export function cancelPrefetches(exceptSessionId?: string): void {
  prefetcher().cancelAll(exceptSessionId);
}
