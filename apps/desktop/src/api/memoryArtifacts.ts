import { resolveMemoryPath } from "@/api/memoryPath";
import { ApiError } from "@/api/core";
import {
  listWikiPages,
  readWikiPage,
  wikiExcerptText,
  wikiMomentAt,
  wikiRedirectTo,
  type WikiPage,
  type WikiPageSummary
} from "@/api/wiki";
import { DOM_EXCEPTION_NAME } from "@/lib/dom/domErrors";
import { frontmatterValue, parseMarkdownFile, type Frontmatter } from "@/lib/markdown/frontmatter";
import {
  type MemoryArtifactDetailResponse,
  type MemoryArtifactSummariesResponse,
  type MemoryArtifactSummary
} from "@/api/memoryArtifactTypes";
import { WIKI_RESOURCE_STATE } from "@/lib/protocolValues/wiki";

let inFlightPages: Promise<WikiPageSummary[]> | null = null;

export function invalidateMemoryPages(): void {
  inFlightPages = null;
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

export function resolvePageOrThrow(
  pages: readonly WikiPageSummary[],
  rawPath: string
): WikiPageSummary {
  const path = canonicalArtifactPath(rawPath);
  const page = resolveMemoryPath(pages, path);
  if (!page) throw new ApiError({ status: 404, data: { detail: `Unknown wiki page: ${path}` } });
  return page;
}

export async function loadPages(signal?: AbortSignal): Promise<WikiPageSummary[]> {
  signal?.throwIfAborted();
  if (inFlightPages === null) {
    const pending = listWikiPages().then((snapshot) => snapshot.pages.slice());
    inFlightPages = pending;
    const clear = () => {
      if (inFlightPages === pending) inFlightPages = null;
    };
    void pending.then(clear, clear);
  }
  const pending = inFlightPages;
  if (signal === undefined) return pending;
  return new Promise<WikiPageSummary[]>((resolve, reject) => {
    const onAbort = () =>
      reject(signal.reason ?? new DOMException("Aborted", DOM_EXCEPTION_NAME.abortError));
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(
      (pages) => {
        signal.removeEventListener("abort", onAbort);
        resolve(pages);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

export async function pageForPath(rawPath: string, signal?: AbortSignal): Promise<WikiPageSummary> {
  const path = canonicalArtifactPath(rawPath);
  return resolvePageOrThrow(await loadPages(signal), path);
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
  const summary = await pageForPath(path, options.signal);
  const page = await readWikiPage(summary.pageId, { signal: options.signal });
  return artifactDetail(page);
}

export function rebuildMemoryArtifactSummaries(
  options: { signal?: AbortSignal | undefined } = {}
): Promise<MemoryArtifactSummariesResponse> {
  invalidateMemoryPages();
  return listMemoryArtifactSummaries({}, options);
}
