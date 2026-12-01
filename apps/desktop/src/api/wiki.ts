import {
  wikiDecoders,
  wikiRequests,
  wikiRoutes,
  WIKI_EXCERPT,
  WIKI_LIST_START,
  WIKI_MOMENT,
  WIKI_NEXT_PAGE,
  WIKI_PAGE_DEFAULT_LIMIT,
  WIKI_PAGE_LIFECYCLE,
  WIKI_PAGE_LIST,
  type WikiDiffBase,
  type WikiExcerpt,
  type WikiHistoryCommit,
  type WikiListStart,
  type WikiMoment,
  type WikiPageLifecycle,
  type WikiPagePage,
  type WikiPage,
  type WikiPageDiff,
  type WikiPageGuard,
  type WikiPageHistoryResponse,
  type WikiPageLinks,
  type WikiPageSummary,
  type WikiRenamePlan,
  type WikiRestoreSide,
  type WikiRevisionConflict
} from "@arden-hq/protocol/wiki";
import { ApiError, apiDecoded, isApiStatus } from "@/api/core";
import { isRecord } from "@arden-hq/std/json";

export type {
  WikiDiffBase,
  WikiHistoryCommit,
  WikiLink,
  WikiPage,
  WikiPageChat,
  WikiPageDiff,
  WikiPageLinks,
  WikiPageSummary,
  WikiRenamePlan,
  WikiRestoreSide
} from "@arden-hq/protocol/wiki";

export function wikiExcerptText(excerpt: WikiExcerpt): string | null {
  return excerpt.kind === WIKI_EXCERPT.text ? excerpt.text : null;
}

export function wikiMomentAt(moment: WikiMoment): string | null {
  return moment.kind === WIKI_MOMENT.at ? moment.at : null;
}

export function wikiRedirectTo(lifecycle: WikiPageLifecycle): string | null {
  return lifecycle.kind === WIKI_PAGE_LIFECYCLE.redirect ? lifecycle.to : null;
}

export interface WikiPageCollection {
  readonly repositoryHead: string | null;
  readonly pages: ReadonlyArray<WikiPageSummary>;
}

export interface UpdateWikiPageInput {
  pageId: string;
  content: string;
  expectedVersion: string;
  expectedHead: string;
}

export interface ArchiveWikiPageInput {
  pageId: string;
  expectedVersion: string;
  expectedHead: string;
}

export interface RestoreWikiHistoryInput {
  pageId: string;
  commitId: string;
  side: WikiRestoreSide;
  expectedVersion: string;
  expectedHead: string;
}

function pageGuard(input: {
  pageId: string;
  expectedVersion: string;
  expectedHead: string;
}): WikiPageGuard {
  return {
    pageId: input.pageId,
    version: input.expectedVersion,
    repositoryHead: input.expectedHead
  };
}

export function wikiRevisionConflict(error: unknown): WikiRevisionConflict | null {
  if (!isApiStatus(error, 409) || !isRecord(error.data)) return null;
  const candidate = isRecord(error.data.detail) ? error.data.detail : error.data;
  if (candidate.error !== "page_revision_conflict" || typeof candidate.message !== "string") {
    return null;
  }
  if (!isRecord(candidate.current) || typeof candidate.current.kind !== "string") return null;
  if (candidate.current.kind === "unavailable") {
    return {
      error: "page_revision_conflict",
      message: candidate.message,
      current: { kind: "unavailable" }
    };
  }
  if (
    candidate.current.kind === "page" &&
    typeof candidate.current.version === "string" &&
    typeof candidate.current.content === "string"
  ) {
    return {
      error: "page_revision_conflict",
      message: candidate.message,
      current: {
        kind: "page",
        version: candidate.current.version,
        content: candidate.current.content
      }
    };
  }
  return null;
}

const KEPT_PAGES = [
  { path: "agents.md", label: "Global instructions" },
  { path: "forgotten.md", label: "Forgotten" }
] as const;

export type KeptWikiPage = (typeof KEPT_PAGES)[number];

export function keptWikiPageRank(path: string): number {
  const key = path.toLowerCase();
  return KEPT_PAGES.findIndex((page) => page.path === key);
}

export function keptWikiPage(path: string): KeptWikiPage | undefined {
  return KEPT_PAGES[keptWikiPageRank(path)];
}

export async function listWikiPages(
  options: { signal?: AbortSignal | undefined } = {}
): Promise<WikiPageCollection> {
  const collect = async (attempt: number): Promise<WikiPageCollection> => {
    let start: WikiListStart = { kind: WIKI_LIST_START.first };
    let repositoryHead: string | null | undefined;
    const pages: WikiPageSummary[] = [];
    try {
      for (;;) {
        const page: WikiPagePage = await apiDecoded(
          wikiRoutes.pages({
            includeRedirects: false,
            limit: WIKI_PAGE_DEFAULT_LIMIT,
            start
          }),
          wikiDecoders.pages,
          { signal: options.signal }
        );
        if (page.kind === WIKI_PAGE_LIST.empty) break;
        if (repositoryHead === undefined) repositoryHead = page.repositoryHead;
        else if (repositoryHead !== page.repositoryHead) {
          throw new ApiError({ status: 409, text: "Wiki changed while reading pages" });
        }
        pages.push(...page.pages);
        if (page.next.kind === WIKI_NEXT_PAGE.end) break;
        start = { kind: WIKI_LIST_START.after, cursor: page.next.cursor };
      }
      return { repositoryHead: repositoryHead ?? null, pages };
    } catch (error) {
      if (attempt === 0 && isApiStatus(error, 409)) {
        return collect(1);
      }
      throw error;
    }
  };
  return collect(0);
}

export async function listArchivedWikiPages(
  options: { signal?: AbortSignal | undefined } = {}
): Promise<WikiPageCollection> {
  const response = await apiDecoded(wikiRoutes.archivedPages, wikiDecoders.archivedPages, {
    signal: options.signal
  });
  return response.kind === WIKI_PAGE_LIST.empty
    ? { repositoryHead: null, pages: [] }
    : { repositoryHead: response.repositoryHead, pages: [...response.pages] };
}

export function readWikiPage(
  pageId: string,
  options: { signal?: AbortSignal | undefined } = {}
): Promise<WikiPage> {
  return apiDecoded(wikiRoutes.page(pageId), wikiDecoders.page, { signal: options.signal });
}

export function readWikiPageLinks(
  pageId: string,
  options: { signal?: AbortSignal | undefined } = {}
): Promise<WikiPageLinks> {
  return apiDecoded(wikiRoutes.links(pageId), wikiDecoders.links, { signal: options.signal });
}

export function readWikiPageHistory(
  pageId: string,
  options: { signal?: AbortSignal | undefined; limit?: number } = {}
): Promise<WikiHistoryCommit[]> {
  return apiDecoded<WikiPageHistoryResponse>(
    wikiRoutes.history(pageId, { limit: options.limit ?? 50 }),
    wikiDecoders.history,
    { signal: options.signal }
  ).then((response) => response.commits.slice());
}

export function readWikiPageDiff(
  pageId: string,
  input: {
    base: WikiDiffBase;
    target: string;
    offset?: number;
    limit?: number;
    signal?: AbortSignal | undefined;
  }
): Promise<WikiPageDiff> {
  return apiDecoded(
    wikiRoutes.diff(pageId, {
      base: input.base,
      target: input.target,
      offset: input.offset ?? 0,
      limit: input.limit ?? 65_536
    }),
    wikiDecoders.diff,
    { signal: input.signal }
  );
}

export interface WikiRenameRequest {
  pageId: string;
  newPath: string;
  newTitle: string;
  expectedVersion: string;
  expectedHead: string;
}

export interface WikiRenamePreview {
  plan: WikiRenamePlan;
  request: WikiRenameRequest;
}

function postRename(route: string, request: WikiRenameRequest): Promise<WikiRenamePlan> {
  return apiDecoded(route, wikiDecoders.rename, {
    method: "POST",
    body: wikiRequests.rename(pageGuard(request), {
      newPath: request.newPath,
      newTitle: request.newTitle
    })
  });
}

export async function previewWikiRename(input: {
  pageId: string;
  newPath: string;
  newTitle: string;
}): Promise<WikiRenamePreview> {
  const page = await readWikiPage(input.pageId);
  if (page.repositoryHead == null) throw new Error("Memory has no saved version yet. Try again.");
  const request = { ...input, expectedVersion: page.version, expectedHead: page.repositoryHead };
  return { plan: await postRename(wikiRoutes.renamePreview, request), request };
}

export function renameWikiPage(request: WikiRenameRequest): Promise<WikiRenamePlan> {
  return postRename(wikiRoutes.rename, request);
}

export function updateWikiPage(input: UpdateWikiPageInput): Promise<WikiPage> {
  return apiDecoded(wikiRoutes.page(input.pageId), wikiDecoders.page, {
    method: "PUT",
    body: wikiRequests.update(pageGuard(input), input.content)
  });
}

export async function archiveWikiPage(input: ArchiveWikiPageInput): Promise<void> {
  await apiDecoded(wikiRoutes.archive(input.pageId), wikiDecoders.archived, {
    method: "POST",
    body: wikiRequests.archive(pageGuard(input))
  });
}

export function restoreArchivedWikiPage(input: ArchiveWikiPageInput): Promise<WikiPage> {
  return apiDecoded(wikiRoutes.restoreArchived(input.pageId), wikiDecoders.page, {
    method: "POST",
    body: wikiRequests.restoreArchived(pageGuard(input))
  });
}

export function restoreWikiHistory(input: RestoreWikiHistoryInput): Promise<WikiPage> {
  return apiDecoded(wikiRoutes.historyRestore(input.pageId, input.commitId), wikiDecoders.page, {
    method: "POST",
    body: wikiRequests.restoreHistory(pageGuard(input), input.side)
  });
}
