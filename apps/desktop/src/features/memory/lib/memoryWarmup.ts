import { after, whenIdle, type Cancel } from "@/lib/dom/schedule";
import { getPageLinks } from "@/api/memoryPageLinks";
import { readSharedMemoryIndex } from "@/api/memoryArtifacts";
import { memoryIndexCache } from "@/features/memory/lib/memoryViewCache";
import { runWhenQuiet } from "@/lib/data/whenQuiet";
import { WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import { getState, useStore } from "@/stores";
import { selectWorkingSessionIds } from "@/stores/session-sets";
import { DOM_EXCEPTION_NAME, isAbortError } from "@/lib/dom/domErrors";

const MEMORY_WARM_SETTLE_MS = 5_000;
let memoryWarmed = false;
let memoryWarmupScheduled = false;
let memoryLinksWarmed = false;

async function warmMemory(signal: AbortSignal): Promise<void> {
  try {
    let index = memoryIndexCache.get();
    if (index === undefined) {
      index = await readSharedMemoryIndex({ signal });
      if (memoryIndexCache.get() === undefined) memoryIndexCache.set(index);
    }
    if (!memoryLinksWarmed) {
      const path = index.artifacts[0]?.path;
      if (path !== undefined) await getPageLinks({ path, limit: 100, offset: 0 }, { signal });
      memoryLinksWarmed = true;
    }
    if (!signal.aborted) void WORKSPACE_ROUTES.memory.route.prepare().catch(() => undefined);
  } catch (error: unknown) {
    if (signal.aborted)
      throw signal.reason ?? new DOMException("Aborted", DOM_EXCEPTION_NAME.abortError);
    if (isAbortError(error)) throw error;
  }
}

export function prefetchMemoryWhenIdle(): void {
  if (memoryWarmed || memoryWarmupScheduled) return;
  memoryWarmupScheduled = true;
  runWhenQuiet(
    {
      isQuiet: () => {
        const state = getState();
        return state.connected && selectWorkingSessionIds(state).size === 0;
      },
      subscribe: (listener) => useStore.subscribe(listener),
      afterIdle: (callback) => {
        let cancelIdle: Cancel | undefined;
        const cancelSettle = after(MEMORY_WARM_SETTLE_MS, () => {
          cancelIdle = whenIdle(callback, { timeoutMs: 5_000, fallbackMs: 0 });
        });
        return () => {
          cancelSettle();
          cancelIdle?.();
        };
      }
    },
    async (signal) => {
      let completed = false;
      try {
        await warmMemory(signal);
        completed = true;
      } finally {
        if (completed && !signal.aborted) {
          memoryWarmed = true;
          memoryWarmupScheduled = false;
        }
      }
    }
  );
}
