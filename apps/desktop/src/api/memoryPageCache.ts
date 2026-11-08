import type { WikiPageSummary } from "@/api/wiki";

export interface MemoryPageCacheRead {
  readonly owner: symbol;
  readonly generation: number;
}

interface MemoryPageCacheState {
  byPath: Map<string, string>;
  byId: Map<string, WikiPageSummary>;
  generation: number;
  repositoryHead: string | null;
}

function emptyState(): MemoryPageCacheState {
  return {
    byPath: new Map(),
    byId: new Map(),
    generation: 0,
    repositoryHead: null
  };
}

function clear(state: MemoryPageCacheState, repositoryHead: string | null): void {
  state.byPath.clear();
  state.byId.clear();
  state.repositoryHead = repositoryHead;
}

function upsert(state: MemoryPageCacheState, page: WikiPageSummary): void {
  const previous = state.byId.get(page.pageId);
  if (previous && previous.path !== page.path) state.byPath.delete(previous.path);

  const displacedId = state.byPath.get(page.path);
  if (displacedId && displacedId !== page.pageId) state.byId.delete(displacedId);

  state.byId.set(page.pageId, page);
  state.byPath.set(page.path, page.pageId);
}

export class MemoryPageCache {
  private readonly owner = Symbol("MemoryPageCache");
  private readonly state = emptyState();

  beginRead(): MemoryPageCacheRead {
    this.state.generation += 1;
    return { owner: this.owner, generation: this.state.generation };
  }

  getByPath(path: string): WikiPageSummary | undefined {
    const pageId = this.state.byPath.get(path);
    return pageId === undefined ? undefined : this.state.byId.get(pageId);
  }

  getById(pageId: string): WikiPageSummary | undefined {
    return this.state.byId.get(pageId);
  }

  commitSnapshot(
    read: MemoryPageCacheRead,
    repositoryHead: string | null,
    pages: readonly WikiPageSummary[],
    signal?: AbortSignal
  ): boolean {
    const state = this.currentRead(read, signal);
    if (!state) return false;

    const pageIds = new Set<string>();
    const paths = new Set<string>();
    for (const page of pages) {
      if (page.repositoryHead !== repositoryHead) {
        throw new Error(`Wiki snapshot head mismatch for ${page.pageId}`);
      }
      if (pageIds.has(page.pageId)) throw new Error(`Duplicate wiki page id: ${page.pageId}`);
      if (paths.has(page.path)) throw new Error(`Duplicate wiki page path: ${page.path}`);
      pageIds.add(page.pageId);
      paths.add(page.path);
    }

    clear(state, repositoryHead);
    for (const page of pages) upsert(state, page);
    return true;
  }

  commitPage(read: MemoryPageCacheRead, page: WikiPageSummary, signal?: AbortSignal): boolean {
    const state = this.currentRead(read, signal);
    if (!state) return false;
    if (state.repositoryHead !== page.repositoryHead) clear(state, page.repositoryHead);
    upsert(state, page);
    return true;
  }

  commitMutation(page: WikiPageSummary): void {
    this.advance();
    clear(this.state, page.repositoryHead);
    upsert(this.state, page);
  }

  invalidate(): void {
    this.advance();
    clear(this.state, null);
  }

  private advance(): void {
    this.state.generation += 1;
  }

  private currentRead(
    read: MemoryPageCacheRead,
    signal?: AbortSignal
  ): MemoryPageCacheState | null {
    if (read.owner !== this.owner || signal?.aborted === true) return null;
    return this.state.generation === read.generation ? this.state : null;
  }
}
