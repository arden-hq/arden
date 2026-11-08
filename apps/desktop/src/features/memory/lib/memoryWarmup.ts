import { getPageLinks, readSharedMemoryIndex } from "@/api/memoryArtifacts";
import { memoryIndexCache } from "@/features/memory/lib/memoryViewCache";
import { runWhenQuiet } from "@/lib/data/whenQuiet";
import { WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import { getState, useStore } from "@/stores";
import { selectWorkingSessionIds } from "@/stores/session-sets";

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
    if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
    if (error instanceof Error && error.name === "AbortError") throw error;
    // A warm-up that misses leaves the open to read.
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
        let idleHandle: number | undefined;
        const settle = window.setTimeout(() => {
          const idle = window.requestIdleCallback;
          if (typeof idle === "function") idleHandle = idle(callback, { timeout: 5_000 });
          else callback();
        }, MEMORY_WARM_SETTLE_MS);
        return () => {
          window.clearTimeout(settle);
          if (idleHandle !== undefined) window.cancelIdleCallback?.(idleHandle);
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
