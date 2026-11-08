import { useEffect, useSyncExternalStore } from "react";
import type { SpaceWorkPage, SpaceWorkPageOptions } from "@arden-hq/protocol/spaces/work";
import { fetchWorkPage } from "@/api/spaces";
import { moduleState } from "@/lib/data/moduleState";
import { RefreshQueue } from "@/lib/data/refreshQueue";
import { subscribeWorkChanges } from "@/lib/data/workChanges";
import { registerMountedWork } from "@/lib/data/workResync";

const empty: SpaceWorkPage = {
  items: [],
  events: [],
  comments: [],
  attachments: [],
  runs: [],
  results: [],
  approvals: [],
  next_cursor: null
};
interface WorkSnapshot {
  readonly page: SpaceWorkPage;
  readonly loaded: boolean;
  readonly error: string | undefined;
}

class WorkCollection {
  private state: WorkSnapshot = { page: empty, loaded: false, error: undefined };
  private hadListener = false;
  private abandoned(): boolean {
    return this.hadListener && this.listeners.size === 0;
  }
  private readonly listeners = new Set<() => void>();
  private readonly requests = new RefreshQueue<string>();
  constructor(
    private readonly fetchPage: (options: SpaceWorkPageOptions) => Promise<SpaceWorkPage>
  ) {}
  readonly snapshot = (): WorkSnapshot => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.hadListener = true;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(state: WorkSnapshot): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  private async read(options: SpaceWorkPageOptions): Promise<SpaceWorkPage> {
    try {
      return await this.fetchPage(options);
    } catch (error) {
      this.publish({ ...this.state, error: String(error) });
      throw error;
    }
  }
  private merge(page: SpaceWorkPage, target?: string, advance = false): void {
    const current = this.state.page;
    const refreshed = new Set<string>();
    if (target && !page.items.some((item) => item.item_id === target)) refreshed.add(target);
    const items = new Map(current.items.map((item) => [item.item_id, item]));
    if (target && !page.items.some((item) => item.item_id === target)) items.delete(target);
    for (const item of page.items) {
      if ((items.get(item.item_id)?.updated_at ?? "") <= item.updated_at) {
        items.set(item.item_id, item);
        refreshed.add(item.item_id);
      }
    }
    this.publish({
      ...this.state,
      loaded: true,
      error: undefined,
      page: {
        items: [...items.values()],
        events: [
          ...current.events.filter((row) => !row.item_id || !refreshed.has(row.item_id)),
          ...page.events.filter((row) => row.item_id !== null && refreshed.has(row.item_id))
        ],
        comments: [
          ...current.comments.filter((row) => !refreshed.has(row.item_id)),
          ...page.comments.filter((row) => refreshed.has(row.item_id))
        ],
        attachments: [
          ...current.attachments.filter((row) => !refreshed.has(row.item_id)),
          ...page.attachments.filter((row) => refreshed.has(row.item_id))
        ],
        runs: [
          ...current.runs.filter((row) => !refreshed.has(row.item_id)),
          ...page.runs.filter((row) => refreshed.has(row.item_id))
        ],
        approvals: [
          ...current.approvals.filter((row) => !refreshed.has(row.item_id)),
          ...page.approvals.filter((row) => refreshed.has(row.item_id))
        ],
        results: [
          ...current.results.filter((row) => !refreshed.has(row.item_id)),
          ...page.results.filter((row) => refreshed.has(row.item_id))
        ],
        next_cursor: advance || !this.state.loaded ? page.next_cursor : current.next_cursor
      }
    });
  }
  readonly refresh = async (targetItemId?: string): Promise<boolean> => {
    await this.requests.read(targetItemId ?? "head", async () => {
      const page = await this.read(targetItemId ? { targetItemId } : {});
      this.merge(page, targetItemId);
    });
    return !targetItemId || this.state.page.items.some((item) => item.item_id === targetItemId);
  };
  readonly changed = (itemId: string): Promise<void> =>
    this.requests.invalidate(itemId, async () => {
      this.merge(await this.read({ itemId, limit: 1 }), itemId);
    });
  readonly load = (): Promise<void> =>
    this.requests.read("all", async () => {
      await this.refresh();
      for (let cursor = this.state.page.next_cursor; cursor !== null && !this.abandoned();) {
        const page = await this.read({ cursor });
        this.merge(page, undefined, true);
        cursor = page.next_cursor;
      }
    });
  readonly revalidate = (): Promise<void> =>
    this.requests.read("all", async () => {
      const fresh = new WorkCollection(this.fetchPage);
      await fresh.load();
      this.publish(fresh.snapshot());
    });
}

interface CachedWork {
  readonly collection: WorkCollection;
  mounts: number;
  missed: Set<string> | "all";
}
const cachedWork = moduleState(() => new Map<string, CachedWork>());

function workFor(spaceId: string | null | undefined): CachedWork {
  const key = spaceId ?? "";
  const found = cachedWork().get(key);
  if (found) return found;
  const entry: CachedWork = {
    collection: new WorkCollection((options) =>
      fetchWorkPage({ ...options, ...(spaceId ? { spaceId } : {}) })
    ),
    mounts: 0,
    missed: new Set()
  };
  cachedWork().set(key, entry);
  return entry;
}

subscribeWorkChanges((itemId) => {
  for (const entry of cachedWork().values()) {
    if (entry.mounts > 0) void entry.collection.changed(itemId).catch(() => undefined);
    else if (entry.missed !== "all") entry.missed.add(itemId);
  }
});
registerMountedWork({
  load: async () => {
    for (const entry of cachedWork().values()) if (entry.mounts === 0) entry.missed = "all";
  }
});

function revisit(entry: CachedWork): Promise<unknown> {
  const { collection, missed } = entry;
  entry.missed = new Set();
  if (missed === "all")
    return collection.snapshot().loaded ? collection.revalidate() : collection.load();
  return Promise.all([
    collection.load(),
    ...[...missed].map((itemId) => collection.changed(itemId))
  ]);
}

function mountWork(entry: CachedWork): () => void {
  entry.mounts += 1;
  const unregister = registerMountedWork(entry.collection);
  void revisit(entry).catch(() => undefined);
  return () => {
    entry.mounts -= 1;
    unregister();
  };
}

export function useWorkCollection(spaceId?: string | null) {
  const entry = workFor(spaceId);
  const collection = entry.collection;
  const state = useSyncExternalStore(collection.subscribe, collection.snapshot);
  useEffect(() => mountWork(entry), [entry]);
  return {
    ...state.page,
    loaded: state.loaded,
    error: state.error,
    refresh: collection.refresh,
    load: collection.load
  };
}
