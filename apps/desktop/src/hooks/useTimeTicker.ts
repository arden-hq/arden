import { useState } from "react";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";

export function useTimeTicker(intervalMs: number | null = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useVisibilityPoll(() => setNow(Date.now()), intervalMs);
  return now;
}

export function elapsedSince(startedAt: number, now: number): number {
  return Math.max(0, now - startedAt);
}
