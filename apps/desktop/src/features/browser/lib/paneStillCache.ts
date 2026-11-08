import { useSyncExternalStore } from "react";
import { browserBridge } from "@/lib/desktop/bridge";

const stills = new Map<string, string>();
const inFlight = new Set<string>();
const listeners = new Set<() => void>();

export function refreshStill(tabRef: string): void {
  if (inFlight.has(tabRef)) return;
  inFlight.add(tabRef);
  void browserBridge()
    .captureStill(tabRef)
    .then((still) => {
      if (!still) return;
      stills.set(tabRef, still.data_url);
      for (const listener of listeners) listener();
    })
    .catch(() => undefined)
    .finally(() => inFlight.delete(tabRef));
}

export function useStill(tabRef: string | null): string | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (tabRef === null ? undefined : stills.get(tabRef)),
    () => undefined
  );
}
