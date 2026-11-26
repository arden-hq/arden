import { whenVisible } from "@/lib/dom/visiblePoll";
import { useSubscription } from "@/lib/react/useSubscription";
import { getActiveRunsApi } from "@/api/chat";
import type { ActiveRunSummary } from "@arden-hq/protocol/chat";
import { useStore } from "@/stores";
import { refreshCachedActiveSessionHistories } from "@/actions/history";

const POLL_INTERVAL_MS = 2000;
const IDLE_POLL_INTERVAL_MS = 10_000;

function runStatusSnapshots(runs: ReadonlyArray<ActiveRunSummary>) {
  return runs.map((run) => ({
    runId: run.runId,
    turnId: run.turnId,
    sessionId: run.sessionId,
    status: run.status
  }));
}

export function useActiveRuns(): void {
  const connected = useStore((s) => s.connected);
  const syncActiveRuns = useStore((s) => s.syncActiveRuns);

  useSubscription(() => {
    if (!connected) return;
    let disposed = false;
    let cancelWait: (() => void) | undefined;
    let active = false;

    function next() {
      cancelWait?.();
      if (!disposed)
        cancelWait = whenVisible(
          () => void tick(),
          active ? POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS
        );
    }

    async function tick() {
      try {
        const data = await getActiveRunsApi();
        if (disposed) return;
        const runs = runStatusSnapshots(data.activeRuns);
        active = runs.length > 0;
        syncActiveRuns(runs);
        void refreshCachedActiveSessionHistories(runs);
      } catch {}
      next();
    }

    cancelWait = whenVisible(() => void tick(), 0);
    return () => {
      disposed = true;
      cancelWait?.();
    };
  }, [connected, syncActiveRuns]);
}
