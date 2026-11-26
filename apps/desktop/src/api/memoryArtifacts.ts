import { resolveMemoryPath } from "@/api/memoryPath";
import { ApiError } from "@/api/core";
import { MemoryPageCache, type MemoryPageCacheRead } from "@/api/memoryPageCache";
import {
  listWikiPages,
  readWikiPage,
  wikiExcerptText,
  wikiMomentAt,
  wikiRedirectTo,
  type WikiPage,
  type WikiPageSummary
} from "@/api/wiki";
import { frontmatterValue, parseMarkdownFile, type Frontmatter } from "@/lib/markdown/frontmatter";
import {
  type MemoryArtifactDetailResponse,
  type MemoryArtifactSummariesResponse,
  type MemoryArtifactSummary
} from "@/api/memoryArtifactTypes";
import { WIKI_RESOURCE_STATE } from "@/lib/protocolValues/wiki";

export const pageCache = new MemoryPageCache();

export function cachedMemoryPageVersion(path: string): string | undefined {
  return pageCache.getByPath(canonicalArtifactPath(path))?.version;
}

export function invalidateMemoryArtifactCache(): void {
  pageCache.invalidate();
  sharedIndex?.controller.abort();
  sharedIndex = undefined;
}

const SHARED_INDEX_FRESH_MS = 60_000;

let sharedIndex:
  | {
      readonly at: number;
      readonly controller: AbortController;
      readonly read: Promise<MemoryArtifactSummariesResponse>;
      consumers: number;
      settled: boolean;
    }
  | undefined;

export function readSharedMemoryIndex(
  options: { signal?: AbortSignal | undefined } = {}
): Promise<MemoryArtifactSummariesResponse> {
  const signal = options.signal;
  if (signal?.aborted)
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  const now = Date.now();
  let entry = sharedIndex;
  if (entry === undefined || now - entry.at >= SHARED_INDEX_FRESH_MS) {
    const controller = new AbortController();
    const next = {
      at: now,
      controller,
      read: listMemoryArtifactSummaries({}, { signal: controller.signal }),
      consumers: 0,
      settled: false
    };
    entry = next;
    sharedIndex = next;
    next.read.then(
      () => {
        next.settled = true;
      },
      () => {
        next.settled = true;
        if (sharedIndex === next) sharedIndex = undefined;
      }
    );
  }

  const current = entry;
  current.consumers += 1;
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal?.removeEventListener("abort", onAbort);
      current.consumers -= 1;
      if (current.consumers === 0 && !current.settled) {
        if (sharedIndex === current) sharedIndex = undefined;
        current.controller.abort();
      }
    };
    const onAbort = () => {
      release();
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    current.read.then(
      (value) => {
        release();
        resolve(value);
      },
      (error: unknown) => {
        release();
        reject(error);
      }
    );
    if (signal?.aborted) onAbort();
  });
}

const DOT_SEGMENTS: ReadonlySet<string> = new Set([".", ".."]);

function canonicalArtifactPath(path: string): string {
  const parts = path.split("/");
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    /^[A-Za-z]:\//.test(path) ||
    parts.some((part) => part === "" || DOT_SEGMENTS.has(part))
  ) {
    throw new Error("Invalid memory artifact path");
  }
  return path;
}

function directory(path: string): string {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

function pageFrontmatter(page: WikiPageSummary): Frontmatter {
  const raw: Record<string, unknown> = {
    ...page.metadata,
    page_id: page.pageId,
    title: page.title,
    aliases: page.aliases,
    lifecycle: page.lifecycle.kind,
    ...(wikiRedirectTo(page.lifecycle) === null
      ? {}
      : { redirect_to: wikiRedirectTo(page.lifecycle) })
  };
  const result: Frontmatter = {};
  for (const [key, value] of Object.entries(raw)) {
    result[key] = frontmatterValue(value);
  }
  return result;
}

function artifactSummary(page: WikiPageSummary): MemoryArtifactSummary {
  const summary = typeof page.metadata.summary === "string" ? page.metadata.summary : null;
  return {
    path: page.path,
    aliases: page.aliases,
    title: page.title,
    directory: directory(page.path),
    snippet: wikiExcerptText(page.excerpt),
    summary,
    revision: page.version,
    editable: page.resourceState === WIKI_RESOURCE_STATE.active,
    updatedAt: wikiMomentAt(page.updated),
    createdAt: wikiMomentAt(page.created),
    pageId: page.pageId,
    repositoryHead: page.repositoryHead
  };
}

export function artifactDetail(page: WikiPage): MemoryArtifactDetailResponse {
  const summary = artifactSummary(page);
  return {
    artifact: {
      ...summary,
      revision: page.version,
      content: parseMarkdownFile(page.content).body,
      editableContent: page.content,
      frontmatter: pageFrontmatter(page)
    }
  };
}

export async function loadPages(
  signal?: AbortSignal,
  cacheRead: MemoryPageCacheRead = pageCache.beginRead()
): Promise<WikiPageSummary[]> {
  const snapshot = await listWikiPages({ signal });
  pageCache.commitSnapshot(cacheRead, snapshot.repositoryHead, snapshot.pages, signal);
  return snapshot.pages.slice();
}

export async function pageForPath(
  rawPath: string,
  signal?: AbortSignal,
  cacheRead?: MemoryPageCacheRead
): Promise<WikiPageSummary> {
  const path = canonicalArtifactPath(rawPath);
  const cached = pageCache.getByPath(path);
  if (cached) return cached;
  const pages = await loadPages(signal, cacheRead ?? pageCache.beginRead());
  const page = resolveMemoryPath(pages, path);
  if (!page) throw new ApiError({ status: 404, data: { detail: `Unknown wiki page: ${path}` } });
  return page;
}

export async function listMemoryArtifactSummaries(
  params: { q?: string } = {},
  options: { signal?: AbortSignal | undefined } = {}
): Promise<MemoryArtifactSummariesResponse> {
  const query = params.q?.trim().toLocaleLowerCase() ?? "";
  const pages = await loadPages(options.signal);
  const artifacts = pages
    .map(artifactSummary)
    .filter(
      (artifact) =>
        !query ||
        artifact.path.toLocaleLowerCase().includes(query) ||
        artifact.title.toLocaleLowerCase().includes(query)
    );
  return {
    artifacts,
    directories: [...new Set(artifacts.map((artifact) => artifact.directory).filter(Boolean))]
  };
}

export async function readMemoryArtifactDetail(
  path: string,
  options: { signal?: AbortSignal | undefined } = {}
): Promise<MemoryArtifactDetailResponse> {
  const cacheRead = pageCache.beginRead();
  const summary = await pageForPath(path, options.signal, cacheRead);
  const page = await readWikiPage(summary.pageId, { signal: options.signal });
  pageCache.commitPage(cacheRead, page, options.signal);
  return artifactDetail(page);
}

export function rebuildMemoryArtifactSummaries(
  options: { signal?: AbortSignal | undefined } = {}
): Promise<MemoryArtifactSummariesResponse> {
  return listMemoryArtifactSummaries({}, options);
}
