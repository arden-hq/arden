import { useSyncExternalStore } from "react";
import { browserBridge } from "@/lib/desktop/bridge";

let pending: string | undefined;
const listeners = new Set<() => void>();

export async function openTabForTyping(input: { profile_ref?: string }): Promise<void> {
  const tab = await browserBridge().open(input);
  pending = tab.tab_ref;
  for (const listener of listeners) listener();
}

export function usePendingAddressFocus(): string | undefined {
  return useSyncExternalStore(subscribe, () => pending);
}

export function clearAddressFocus(): void {
  pending = undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
