import { useSyncExternalStore } from "react";
import { moduleState } from "@/lib/data/moduleState";

const boots = moduleState(() => ({
  seen: new Set<string>(),
  generation: 0,
  heldReads: new Set<() => Promise<void>>()
}));
const holders = new Set<() => void>();

export function noteServerBoot(bootId: string): void {
  const state = boots();
  if (state.seen.has(bootId)) return;
  state.seen.add(bootId);
  if (state.seen.size === 1) return;
  noteServerChanged();
}

export function noteServerChanged(): void {
  const state = boots();
  state.generation += 1;
  for (const markStale of holders) queueMicrotask(markStale);
  for (const read of state.heldReads)
    queueMicrotask(() => {
      void read();
    });
}

export function whenServerBootChanges(markStale: () => void): () => void {
  holders.add(markStale);
  return () => {
    holders.delete(markStale);
  };
}

export function holdServerRead(read: () => Promise<void>): void {
  boots().heldReads.add(read);
  void read();
}

const snapshot = (): number => boots().generation;

export function useServerBootGeneration(): number {
  return useSyncExternalStore(whenServerBootChanges, snapshot, snapshot);
}
