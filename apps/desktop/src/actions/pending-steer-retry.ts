import { ladderDelayMs } from "@arden-hq/std/retry";

export interface PendingSteerIdentity {
  sessionId: string;
  clientId: string;
}

export interface PendingSteerRetryClock {
  now: () => number;
  schedule: (callback: () => void, delayMs: number) => () => void;
}

export interface PendingSteerRetryScheduler {
  ambiguous: (identity: PendingSteerIdentity) => void;
  settled: (identity: PendingSteerIdentity) => void;
  reset: () => void;
}

const DEFAULT_RETRY_DELAYS_MS = [10_000, 30_000, 60_000] as const;

const systemClock: PendingSteerRetryClock = {
  now: Date.now,
  schedule: (callback, delayMs) => {
    const timer = globalThis.setTimeout(callback, delayMs);
    return () => globalThis.clearTimeout(timer);
  }
};

export function createPendingSteerRetryScheduler(options: {
  onDue: (identities: PendingSteerIdentity[]) => void;
  clock?: PendingSteerRetryClock;
  delaysMs?: readonly [number, ...number[]];
}): PendingSteerRetryScheduler {
  const clock = options.clock ?? systemClock;
  const delaysMs = options.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  if (delaysMs.some((delayMs) => !Number.isFinite(delayMs) || delayMs <= 0)) {
    throw new Error("Pending steer retry delays must be positive finite numbers");
  }

  const attempts = new Map<string, number>();
  const scheduled = new Map<
    string,
    {
      identity: PendingSteerIdentity;
      dueAt: number;
    }
  >();
  let cancelTimer: (() => void) | undefined;

  const arm = (): void => {
    cancelTimer?.();
    cancelTimer = undefined;
    let nextDueAt: number | undefined;
    for (const retry of scheduled.values()) {
      if (nextDueAt === undefined || retry.dueAt < nextDueAt) nextDueAt = retry.dueAt;
    }
    if (nextDueAt === undefined) return;
    cancelTimer = clock.schedule(flush, Math.max(0, nextDueAt - clock.now()));
  };

  const flush = (): void => {
    cancelTimer = undefined;
    const now = clock.now();
    const due: PendingSteerIdentity[] = [];
    for (const [key, retry] of scheduled) {
      if (retry.dueAt > now) continue;
      scheduled.delete(key);
      due.push(retry.identity);
    }
    arm();
    if (due.length > 0) options.onDue(due);
  };

  return {
    ambiguous: (identity) => {
      const key = identityKey(identity);
      if (scheduled.has(key)) return;
      const attempt = attempts.get(key) ?? 0;
      attempts.set(key, attempt + 1);
      scheduled.set(key, {
        identity,
        dueAt: clock.now() + ladderDelayMs(delaysMs, attempt + 1)
      });
      arm();
    },
    settled: (identity) => {
      const key = identityKey(identity);
      attempts.delete(key);
      if (!scheduled.delete(key)) return;
      arm();
    },
    reset: () => {
      cancelTimer?.();
      cancelTimer = undefined;
      attempts.clear();
      scheduled.clear();
    }
  };
}

export function pendingSteerIdentityKey(identity: PendingSteerIdentity): string {
  return identityKey(identity);
}

function identityKey(identity: PendingSteerIdentity): string {
  return JSON.stringify([identity.sessionId, identity.clientId]);
}
