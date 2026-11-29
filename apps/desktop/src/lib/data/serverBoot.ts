import { moduleState } from "@/lib/data/moduleState";
import { queryClient } from "@/lib/data/queryClient";

const boots = moduleState(() => ({
  seen: new Set<string>(),
  heldReads: new Set<() => Promise<void>>()
}));

export function noteServerBoot(bootId: string): void {
  const state = boots();
  if (state.seen.has(bootId)) return;
  state.seen.add(bootId);
  if (state.seen.size === 1) return;
  noteServerChanged();
}

export function noteServerChanged(): void {
  const state = boots();
  void queryClient.invalidateQueries();
  for (const read of state.heldReads)
    queueMicrotask(() => {
      void read();
    });
}

export function holdServerRead(read: () => Promise<void>): void {
  boots().heldReads.add(read);
  void read();
}
