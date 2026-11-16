import {
  wikiDecoders,
  wikiRequests,
  wikiRoutes,
  type WikiHistoryCommit,
  type WikiPage,
  type WikiPageDiff,
  type WikiPageGuard,
  type WikiPageHistoryResponse,
  type WikiPageLinks,
  type WikiPageSummary,
  type WikiRenamePlan,
  type WikiRevisionConflict
} from "@arden-hq/protocol/wiki";
import { ApiError, apiDecoded, isApiStatus } from "@/api/core";

export type {
  WikiHistoryCommit,
  WikiLink,
  WikiPage,
  WikiPageChat,
  WikiPageDiff,
  WikiPageLinks,
  WikiPageSummary,
  WikiRenamePlan
} from "@arden-hq/protocol/wiki";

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

export interface RestoreWikiMaintenanceChangeInput {
  pageId: string;
  commitId: string;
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

/** The engine's answer when Memory changed after the version a write was based on. Every other
 * 409 is a refusal whose `detail` says why. */
export function wikiRevisionConflict(error: unknown): WikiRevisionConflict | null {
  if (!isApiStatus(error, 409)) return null;
  try {
    return wikiDecoders.revisionConflict(error.data);
  } catch {
    return null;
  }
}

/** Pages the engine keeps at the root of Memory, in the order the Memory tree shows them. Only
 * the owner changes them, and none can be renamed or archived. `forgotten.md` holds its entries
 * in frontmatter and the engine writes its text from them, so the app does not edit it. */
const KEPT_PAGES = [
  { path: "agents.md", label: "Standing rules", readonlyReason: null },
  {
    path: "forgotten.md",
    label: "Forgotten",
    readonlyReason: "Arden keeps this list. Ask in a chat to undo an entry."
  }
] as const;

export type KeptWikiPage = (typeof KEPT_PAGES)[number];

/** The page's place in `KEPT_PAGES`, or -1 for any other page. */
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
    let cursor: string | undefined;
    let repositoryHead: string | null | undefined;
    const pages: WikiPageSummary[] = [];
    try {
      do {
        const page = await apiDecoded(
          wikiRoutes.pages(cursor === undefined ? {} : { cursor }),
          wikiDecoders.pages,
          { signal: options.signal }
        );
        if (repositoryHead === undefined) repositoryHead = page.repositoryHead;
        else if (repositoryHead !== page.repositoryHead) {
          throw new ApiError({ status: 409, text: "Wiki changed while reading pages" });
        }
        pages.push(...page.pages);
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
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
    base: string | null;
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

/** What a rename would change, against the page as it is now. */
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

/** Refused with a revision conflict when Memory changed after the preview. */
export function renameWikiPage(request: WikiRenameRequest): Promise<WikiRenamePlan> {
  return postRename(wikiRoutes.rename, request);
}

export function updateWikiPage(input: UpdateWikiPageInput): Promise<WikiPage> {
  return apiDecoded(wikiRoutes.page(input.pageId), wikiDecoders.page, {
    method: "PUT",
    body: wikiRequests.update(pageGuard(input), input.content)
  });
}

export function archiveWikiPage(input: ArchiveWikiPageInput): Promise<void> {
  return apiDecoded(wikiRoutes.archive(input.pageId), wikiDecoders.archived, {
    method: "POST",
    body: wikiRequests.archive(pageGuard(input))
  }).then(() => undefined);
}

export function restoreWikiMaintenanceChange(
  input: RestoreWikiMaintenanceChangeInput
): Promise<WikiPage> {
  return apiDecoded(wikiRoutes.historyRestore(input.pageId, input.commitId), wikiDecoders.page, {
    method: "POST",
    body: wikiRequests.restoreHistory(pageGuard(input))
  });
}
