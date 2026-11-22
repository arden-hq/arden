import { useEffect, useState } from "react";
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
