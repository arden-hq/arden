import { useEffect } from "react";
import { useLatest } from "@/lib/react/useLatest";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";

export function useVisibilityPoll(callback: () => void | Promise<void>, intervalMs: number): void {
  const cbRef = useLatest(callback);
  useEffect(
    () => startVisiblePoll({ run: () => void cbRef.current(), everyMs: intervalMs }),
    [cbRef, intervalMs]
  );
}
