import { resolveMemoryPath } from "@/api/memoryPath";
import { ApiError } from "@/api/core";
import { MemoryPageCache, type MemoryPageCacheRead } from "@/api/memoryPageCache";
import {
  archiveWikiPage,
  listWikiPages,
  readWikiPage,
  readWikiPageDiff,
  readWikiPageHistory,
  readWikiPageLinks,
  restoreWikiMaintenanceChange,
  updateWikiPage,
  type WikiHistoryCommit,
  type WikiLink,
  type WikiPage,
  type WikiPageChat,
  type WikiPageSummary
} from "@/api/wiki";
import { frontmatterValue, parseMarkdownFile, type Frontmatter } from "@/lib/markdown/frontmatter";

interface PageEditPreview {
  id: string;
  path: string;
  baseRevision: string;
  resultRevision: string;
  patch: string;
}

interface PageEditEvent {
  id: string;
  occurredAt: string;
  sequence: number;
  actor: string;
  origin: "desktop" | "external" | "agent";
  rawOrigin: string;
  reason: string;
  path: string;
  baseRevision: string;
  resultRevision: string;
  diff:
    | { kind: "inline"; patch: string }
    | {
        kind: "revision";
        pageId: string;
        base: string | null;
        target: string;
        addedLines: number;
        removedLines: number;
      };
}

interface PageEditHistory {
  events: PageEditEvent[];
  total: number;
  limit: number;
  nextBeforeSequence: number | null;
}

interface MemoryLink {
  sourcePath: string;
  target: string;
  display: string;
  heading: string | null;
  context: string;
  line: number;
  column: number;
  status: "resolved" | "unresolved";
  resolvedPath: string | null;
  sourceRevision: string;
}

interface PageLinks {
  path: string;
  revision: string;
  stale: boolean;
  outgoing: MemoryLink[];
  backlinks: MemoryLink[];
  cameFrom: ReadonlyArray<WikiPageChat>;
  unlinked: Array<{ sourcePath: string; context: string }>;
  totalOutgoing: number;
  totalBacklinks: number;
  limit: number;
  offset: number;
}

export interface MemoryArtifactSummary {
  aliases: readonly string[];
  path: string;
  title: string;
  directory: string;
  snippet: string | null;
  summary: string | null;
  revision: string | null;
  editable: boolean;
  readonlyReason: string | null;
  updatedAt: string | null;
  createdAt: string | null;
  pageId?: string;
  repositoryHead?: string | null;
}

export interface MemoryArtifactDetail extends Omit<MemoryArtifactSummary, "revision"> {
  revision: string;
  content: string;
  editableContent: string | null;
  frontmatter: Frontmatter;
}

export interface MemoryArtifactSummariesResponse {
  artifacts: MemoryArtifactSummary[];
  directories: string[];
}

export interface MemoryArtifactDetailResponse {
  artifact: MemoryArtifactDetail;
}

interface StoredPreview {
  pageId: string;
  baseRevision: string;
  expectedHead: string;
  candidateContent: string;
  actor: string;
  patch: string;
}

const pageCache = new MemoryPageCache();
const previews = new WeakMap<PageEditPreview, StoredPreview>();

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

function canonicalArtifactPath(path: string): string {
  const parts = path.split("/");
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    /^[A-Za-z]:\//.test(path) ||
    parts.some((part) => part === "" || part === "." || part === "..")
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
    lifecycle: page.lifecycle,
    ...(page.redirectTo == null ? {} : { redirect_to: page.redirectTo })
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
    snippet: page.excerpt,
    summary,
    revision: page.version,
    editable: page.resourceState === "active" && page.path !== "health.md",
    readonlyReason: page.path === "health.md" ? "Generated health report" : null,
    updatedAt: page.updatedAt,
    createdAt: page.createdAt,
    pageId: page.pageId,
    repositoryHead: page.repositoryHead
  };
}

function artifactDetail(page: WikiPage): MemoryArtifactDetailResponse {
  return {
    artifact: {
      ...artifactSummary(page),
      revision: page.version,
      content: parseMarkdownFile(page.content).body,
      editableContent: page.path === "health.md" ? null : page.content,
      frontmatter: pageFrontmatter(page)
    }
  };
}

async function loadPages(
  signal?: AbortSignal,
  cacheRead: MemoryPageCacheRead = pageCache.beginRead()
): Promise<WikiPageSummary[]> {
  const snapshot = await listWikiPages({ signal });
  pageCache.commitSnapshot(cacheRead, snapshot.repositoryHead, snapshot.pages, signal);
  return snapshot.pages.slice();
}

async function pageForPath(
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

function conflict(page: WikiPage): ApiError {
  return new ApiError({
    status: 409,
    data: {
      detail: {
        error: "page_revision_conflict",
        current_revision: page.version,
        current_content: page.content,
        current_head: page.repositoryHead
      }
    }
  });
}

function unifiedPatch(path: string, before: string, after: string): string {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  return [
    `--- ${path}`,
    `+++ ${path}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...beforeLines.map((line) => `-${line}`),
    ...afterLines.map((line) => `+${line}`),
    ""
  ].join("\n");
}

function origin(value: string): PageEditEvent["origin"] {
  if (value === "desktop") return "desktop";
  if (value.includes("agent") || value.includes("tool")) return "agent";
  return "external";
}

function commitChange(commit: WikiHistoryCommit, pageId: string) {
  return commit.changes.find(
    (change) => change.before?.resourceId === pageId || change.after?.resourceId === pageId
  );
}

export async function readPageEditPatch(
  event: PageEditEvent,
  signal?: AbortSignal
): Promise<string> {
  const diff = event.diff;
  if (diff.kind === "inline") return diff.patch;
  let offset = 0;
  let patch = "";
  do {
    const page = await readWikiPageDiff(diff.pageId, {
      base: diff.base,
      target: diff.target,
      offset,
      signal
    });
    patch += page.unifiedDiff;
    offset = page.endOffset;
    if (!page.hasMore) return patch;
  } while (true);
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

export interface PreviewPageEditInput {
  path: string;
  baseRevision: string;
  content: string;
  actor?: string;
}

export async function previewPageEdit(
  input: PreviewPageEditInput,
  options: { signal?: AbortSignal | undefined } = {}
): Promise<PageEditPreview> {
  const cacheRead = pageCache.beginRead();
  const summary = await pageForPath(input.path, options.signal, cacheRead);
  const page = await readWikiPage(summary.pageId, { signal: options.signal });
  pageCache.commitPage(cacheRead, page, options.signal);
  if (page.version !== input.baseRevision) throw conflict(page);
  if (page.repositoryHead == null) throw new Error("Wiki page has no repository head");
  const id = crypto.randomUUID();
  const patch = unifiedPatch(page.path, page.content, input.content);
  const preview: PageEditPreview = {
    id,
    path: page.path,
    baseRevision: page.version,
    resultRevision: page.version,
    patch
  };
  previews.set(preview, {
    pageId: page.pageId,
    baseRevision: page.version,
    expectedHead: page.repositoryHead,
    candidateContent: input.content,
    actor: input.actor ?? "user:desktop",
    patch
  });
  return preview;
}

export interface ApplyPageEditInput {
  preview: PageEditPreview;
}

export async function applyPageEdit(
  input: ApplyPageEditInput
): Promise<{ event: PageEditEvent; revision: string }> {
  const preview = previews.get(input.preview);
  if (!preview) throw new Error("Edit preview expired; review the draft again");
  const page = await updateWikiPage({
    pageId: preview.pageId,
    content: preview.candidateContent,
    expectedVersion: preview.baseRevision,
    expectedHead: preview.expectedHead
  });
  previews.delete(input.preview);
  pageCache.commitMutation(page);
  return {
    revision: page.version,
    event: {
      id: page.repositoryHead ?? page.version,
      occurredAt: page.updatedAt ?? new Date().toISOString(),
      sequence: 0,
      actor: preview.actor,
      origin: "desktop",
      rawOrigin: "desktop",
      reason: "edit wiki page",
      path: page.path,
      baseRevision: preview.baseRevision,
      resultRevision: page.version,
      diff: { kind: "inline", patch: preview.patch }
    }
  };
}

export async function archiveMemoryArtifact(input: {
  path: string;
  baseRevision: string;
}): Promise<void> {
  const summary = await pageForPath(input.path);
  const page = await readWikiPage(summary.pageId);
  if (page.version !== input.baseRevision) throw conflict(page);
  if (page.repositoryHead == null) throw new Error("Wiki page has no repository head");
  await archiveWikiPage({
    pageId: page.pageId,
    expectedVersion: page.version,
    expectedHead: page.repositoryHead
  });
  pageCache.invalidate();
}

export interface RestorePageMaintenanceChangeInput {
  path: string;
  commitId: string;
  expectedVersion: string;
  expectedHead: string;
}

export async function restorePageMaintenanceChange(
  input: RestorePageMaintenanceChangeInput
): Promise<MemoryArtifactDetailResponse> {
  const summary = await pageForPath(input.path);
  const page = await restoreWikiMaintenanceChange({
    pageId: summary.pageId,
    commitId: input.commitId,
    expectedVersion: input.expectedVersion,
    expectedHead: input.expectedHead
  });
  pageCache.commitMutation(page);
  return {
    artifact: {
      ...artifactSummary(page),
      revision: page.version,
      content: parseMarkdownFile(page.content).body,
      editableContent: page.path === "health.md" ? null : page.content,
      frontmatter: pageFrontmatter(page)
    }
  };
}

export interface PageHistoryParams {
  path?: string;
  limit?: number;
  beforeSequence?: number;
}

export async function getPageHistory(
  params: PageHistoryParams = {},
  options: { signal?: AbortSignal | undefined } = {}
): Promise<PageEditHistory> {
  if (params.path == null)
    return { events: [], total: 0, limit: params.limit ?? 100, nextBeforeSequence: null };
  const page = await pageForPath(params.path, options.signal);
  const limit = params.limit ?? 100;
  const commits = await readWikiPageHistory(page.pageId, { signal: options.signal, limit });
  const events = commits.map((commit, index): PageEditEvent => {
    const change = commitChange(commit, page.pageId);
    return {
      id: commit.commitId,
      occurredAt: commit.timestamp,
      sequence: commits.length - index,
      actor: commit.actor,
      origin: origin(commit.origin),
      rawOrigin: commit.origin,
      reason: commit.reason,
      path: change?.after?.path ?? change?.before?.path ?? page.path,
      baseRevision: change?.before?.versionId ?? "",
      resultRevision: change?.after?.versionId ?? "",
      diff: {
        kind: "revision",
        pageId: page.pageId,
        base: commit.parentId,
        target: commit.commitId,
        addedLines: commit.addedLines,
        removedLines: commit.removedLines
      }
    };
  });
  return { events, total: events.length, limit, nextBeforeSequence: null };
}

function mappedLink(
  link: WikiLink,
  current: WikiPageSummary,
  direction: "outgoing" | "backlink",
  pagesById: ReadonlyMap<string, WikiPageSummary>
): MemoryLink {
  const source = direction === "outgoing" ? current : pagesById.get(link.sourcePageId);
  const resolved = link.targetPageId == null ? null : pagesById.get(link.targetPageId);
  return {
    sourcePath: source?.path ?? current.path,
    target: link.target,
    display: link.alias ?? link.target,
    heading: link.heading,
    context: `[[${link.target}${link.alias ? `|${link.alias}` : ""}]]`,
    line: 0,
    column: 0,
    status: link.status,
    resolvedPath: resolved?.path ?? null,
    sourceRevision: source?.version ?? current.version
  };
}

export interface PageLinksParams {
  path: string;
  limit?: number;
  offset?: number;
}

export async function getPageLinks(
  params: PageLinksParams,
  options: { signal?: AbortSignal | undefined } = {}
): Promise<PageLinks> {
  const current = await pageForPath(params.path, options.signal);
  const report = await readWikiPageLinks(current.pageId, { signal: options.signal });
  const linkedPageIds = new Set<string>();
  for (const link of [...report.outgoing, ...report.backlinks]) {
    linkedPageIds.add(link.sourcePageId);
    if (link.targetPageId != null) linkedPageIds.add(link.targetPageId);
  }
  const pagesById = new Map<string, WikiPageSummary>();
  for (const pageId of linkedPageIds) {
    const page = pageCache.getById(pageId);
    if (page) pagesById.set(pageId, page);
  }
  if (pagesById.size < linkedPageIds.size) {
    for (const page of await loadPages(options.signal)) pagesById.set(page.pageId, page);
  }
  const limit = params.limit ?? 100;
  const offset = params.offset ?? 0;
  const outgoing = report.outgoing.map((link) => mappedLink(link, current, "outgoing", pagesById));
  const backlinks = report.backlinks.map((link) =>
    mappedLink(link, current, "backlink", pagesById)
  );
  return {
    path: current.path,
    revision: current.version,
    stale: false,
    outgoing: outgoing.slice(offset, offset + limit),
    backlinks: backlinks.slice(offset, offset + limit),
    cameFrom: report.cameFrom,
    unlinked: [],
    totalOutgoing: outgoing.length,
    totalBacklinks: backlinks.length,
    limit,
    offset
  };
}
