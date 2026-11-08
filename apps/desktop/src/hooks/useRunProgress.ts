import { useCallback, useSyncExternalStore } from "react";
import {
  runProgressSnapshot,
  selectRunProgress,
  subscribeRunProgress
} from "@/stores/run-progress";

export function useRunProgress(runId: string | null): ReturnType<typeof selectRunProgress> {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (runId === null) return () => {};
      return subscribeRunProgress(runId, listener);
    },
    [runId]
  );
  const getSnapshot = useCallback(
    () => (runId === null ? undefined : runProgressSnapshot(runId)),
    [runId]
  );
  return selectRunProgress({
    state: useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  });
}
