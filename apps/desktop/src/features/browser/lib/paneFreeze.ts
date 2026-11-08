import { useSyncExternalStore } from "react";

export const STILL_RELEASE_MS = 100;
export const SETTLE_MS = 140;

let frozen = false;
const listeners = new Set<() => void>();

export function setPaneFrozen(next: boolean): void {
  if (frozen === next) return;
  frozen = next;
  for (const listener of listeners) listener();
}

export function usePaneFrozen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => frozen,
    () => false
  );
}
