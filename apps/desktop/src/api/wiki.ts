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
  type WikiRenameApproval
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
  WikiRenameApproval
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

export function listWikiRenameApprovals(
  options: { signal?: AbortSignal | undefined } = {}
): Promise<WikiRenameApproval[]> {
  return apiDecoded(wikiRoutes.renameApprovals, wikiDecoders.renameApprovals, {
    signal: options.signal
  }).then((approvals) => approvals.slice());
}

export function requestWikiRenameApproval(input: {
  pageId: string;
  newPath: string;
  newTitle: string;
  expectedVersion: string;
  expectedHead: string;
}): Promise<WikiRenameApproval> {
  return apiDecoded(wikiRoutes.renameApprovals, wikiDecoders.renameApproval, {
    method: "POST",
    body: wikiRequests.rename(pageGuard(input), {
      newPath: input.newPath,
      newTitle: input.newTitle
    })
  });
}

export function acceptWikiRenameApproval(approvalId: string): Promise<WikiRenameApproval> {
  return apiDecoded(wikiRoutes.renameDecision(approvalId, "accept"), wikiDecoders.renameApproval, {
    method: "POST"
  });
}

export function rejectWikiRenameApproval(
  approvalId: string,
  resolution?: string
): Promise<WikiRenameApproval> {
  return apiDecoded(wikiRoutes.renameDecision(approvalId, "reject"), wikiDecoders.renameApproval, {
    method: "POST",
    body: wikiRequests.rejectRename(resolution)
  });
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
