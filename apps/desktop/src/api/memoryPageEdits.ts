import { WIKI_CHANGE_ACTION, WIKI_COMMIT_PARENT, WIKI_DIFF_BASE } from "@arden-hq/protocol/wiki";
import { ApiError } from "@/api/core";
import {
  archiveWikiPage,
  readWikiPage,
  readWikiPageDiff,
  readWikiPageHistory,
  restoreWikiHistory,
  updateWikiPage,
  wikiMomentAt,
  type WikiHistoryCommit,
  type WikiPage,
  type WikiRestoreSide
} from "@/api/wiki";
import {
  type MemoryArtifactDetailResponse,
  type PageEditEvent,
  type PageEditHistory,
  type PageEditPreview,
  PAGE_EDIT_EVENT_DIFF_KIND
} from "@/api/memoryArtifactTypes";
import { artifactDetail, pageCache, pageForPath } from "@/api/memoryArtifacts";

interface StoredPreview {
  pageId: string;
  baseRevision: string;
  expectedHead: string;
  candidateContent: string;
  actor: string;
  patch: string;
}

const previews = new WeakMap<PageEditPreview, StoredPreview>();

function conflict(page: WikiPage): ApiError {
  return new ApiError({
    status: 409,
    data: {
      detail: {
        error: "page_revision_conflict",
        message: "The page changed.",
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

function commitChange(
  commit: WikiHistoryCommit,
  pageId: string
): WikiHistoryCommit["changes"][number] | undefined {
  return commit.changes.find(
    (change) =>
      (change.action !== WIKI_CHANGE_ACTION.create && change.before.resourceId === pageId) ||
      change.after.resourceId === pageId
  );
}

export async function readPageEditPatch(
  event: PageEditEvent,
  signal?: AbortSignal
): Promise<string> {
  const diff = event.diff;
  if (diff.kind === PAGE_EDIT_EVENT_DIFF_KIND.inline) return diff.patch;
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
      occurredAt: wikiMomentAt(page.updated) ?? new Date().toISOString(),
      sequence: 0,
      actor: preview.actor,
      reason: "edit wiki page",
      path: page.path,
      restorable: [],
      diff: { kind: PAGE_EDIT_EVENT_DIFF_KIND.inline, patch: preview.patch }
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

export interface RestorePageVersionInput {
  path: string;
  commitId: string;
  side: WikiRestoreSide;
  expectedVersion: string;
  expectedHead: string;
}

export async function restorePageVersion(
  input: RestorePageVersionInput
): Promise<MemoryArtifactDetailResponse> {
  const summary = await pageForPath(input.path);
  const page = await restoreWikiHistory({
    pageId: summary.pageId,
    commitId: input.commitId,
    side: input.side,
    expectedVersion: input.expectedVersion,
    expectedHead: input.expectedHead
  });
  pageCache.commitMutation(page);
  return artifactDetail(page);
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
      reason: commit.reason,
      path: change?.after.path ?? page.path,
      restorable: commit.restorable,
      diff: {
        kind: PAGE_EDIT_EVENT_DIFF_KIND.revision,
        pageId: page.pageId,
        base:
          commit.parent.kind === WIKI_COMMIT_PARENT.commit
            ? { kind: WIKI_DIFF_BASE.version, version: commit.parent.id }
            : { kind: WIKI_DIFF_BASE.empty },
        target: commit.commitId,
        addedLines: commit.addedLines,
        removedLines: commit.removedLines
      }
    };
  });
  return { events, total: events.length, limit, nextBeforeSequence: null };
}
