import { useCallback, useSyncExternalStore } from "react";
import {
  runProgressSnapshot,
  selectRunProgress,
  subscribeRunProgress
} from "@/stores/run-progress";

// One second: a watcher is a person looking at the line, who sees a change within a second.
// Every other subscriber keeps the store's slower check.
const WATCH_INTERVAL_MS = 1_000;

export function useRunProgress(
  runId: string | null,
  { watch = false }: { readonly watch?: boolean } = {}
): ReturnType<typeof selectRunProgress> {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (runId === null) return () => {};
      return subscribeRunProgress(runId, listener, watch ? { intervalMs: WATCH_INTERVAL_MS } : {});
    },
    [runId, watch]
  );
  const getSnapshot = useCallback(
    () => (runId === null ? undefined : runProgressSnapshot(runId)),
    [runId]
  );
  return selectRunProgress({
    state: useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  });
}
