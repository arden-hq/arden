import { useEffect, useState, useSyncExternalStore } from "react";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";

export function useTimeTicker(intervalMs: number | null = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) return;
    return startVisiblePoll({ run: () => setNow(Date.now()), everyMs: intervalMs });
  }, [intervalMs]);
  return now;
}

export function elapsedSince(startedAt: number, now: number): number {
  return Math.max(0, now - startedAt);
}

const SHARED_TICK_MS = 30_000;
const sharedListeners = new Set<() => void>();
let sharedNow = Date.now();
let stopSharedTick: (() => void) | undefined;

function subscribeSharedTick(listener: () => void): () => void {
  sharedListeners.add(listener);
  if (stopSharedTick === undefined) {
    sharedNow = Date.now();
    stopSharedTick = startVisiblePoll({
      run: () => {
        sharedNow = Date.now();
        for (const notify of sharedListeners) notify();
      },
      everyMs: SHARED_TICK_MS,
      runNow: false
    });
  }
  return () => {
    sharedListeners.delete(listener);
    if (sharedListeners.size > 0) return;
    stopSharedTick?.();
    stopSharedTick = undefined;
  };
}

export function useSharedTimeTicker(): number {
  return useSyncExternalStore(subscribeSharedTick, () => sharedNow);
}
