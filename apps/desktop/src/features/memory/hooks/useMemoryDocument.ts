import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from "react";
import { readMemoryArtifactDetail, rebuildMemoryArtifactSummaries } from "@/api/memoryArtifacts";
import { archiveMemoryArtifact, getPageHistory, restorePageVersion } from "@/api/memoryPageEdits";
import { getPageLinks } from "@/api/memoryPageLinks";
import { wikiRevisionConflict } from "@/api/wiki";
import type { SummaryRequest } from "@/features/memory/hooks/useMemorySummaries";
import {
  clearDraft,
  isMissingArtifactError,
  pageEditRestore,
  type MemoryArtifactDetail,
  type MemoryArtifactSummary,
  type PageEditEvent,
  type PageEditHistory,
  type PageLinks
} from "@/features/memory/lib/memoryModel";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMounted } from "@/lib/react/useMounted";
import { useOnMount } from "@/lib/react/useOnMount";

const DETAIL_CACHE_CAP = 32;

interface DetailCache {
  readonly generation: number;
  readonly entries: ReadonlyMap<string, MemoryArtifactDetail>;
}

function putCachedDetail(
  cache: DetailCache,
  generation: number,
  detail: MemoryArtifactDetail
): DetailCache {
  const next = new Map(cache.generation === generation ? cache.entries : undefined);
  next.delete(detail.path);
  next.set(detail.path, detail);
  if (next.size > DETAIL_CACHE_CAP) {
    const oldest = next.keys().next().value;
    if (oldest !== undefined) next.delete(oldest);
  }
  return { generation, entries: next };
}

function dropCachedDetail(cache: DetailCache, path: string): DetailCache {
  if (!cache.entries.has(path)) return cache;
  const next = new Map(cache.entries);
  next.delete(path);
  return { generation: cache.generation, entries: next };
}

interface SummariesBridge {
  setArtifacts: Dispatch<SetStateAction<MemoryArtifactSummary[]>>;
  load: (onAccepted?: () => void) => Promise<boolean>;
  beginSummaryRequest: () => SummaryRequest;
  isCurrentSummaryRequest: (request: SummaryRequest) => boolean;
  acceptSummaries: (artifacts: MemoryArtifactSummary[], directories?: string[]) => void;
}

export function useMemoryDocument({
  selectedArtifact,
  navigationVersion,
  activeDetail,
  setActiveDetail,
  setTabs,
  setDiffClosing,
  mutationPendingRef,
  diffEvent,
  clearSelection,
  isSelected,
  summaries
}: {
  selectedArtifact: MemoryArtifactSummary | null;
  navigationVersion: number;
  activeDetail: MemoryArtifactDetail | null;
  setActiveDetail: Dispatch<SetStateAction<MemoryArtifactDetail | null>>;
  setTabs: Dispatch<SetStateAction<string[]>>;
  setDiffClosing: Dispatch<SetStateAction<boolean>>;
  mutationPendingRef: RefObject<boolean>;
  diffEvent: PageEditEvent | null;
  clearSelection: (path?: string) => void;
  isSelected: (path: string) => boolean;
  summaries: SummariesBridge;
}): {
  visibleDetail: MemoryArtifactDetail | null;
  archiveError: string | null;
  contentLoading: boolean;
  contentError: string | null;
  contentNotice: string | null;
  contentRefreshKey: number;
  restorePending: boolean;
  restoreError: string | null;
  pageMutationPending: boolean;
  refresh: () => void;
  clearNotice: () => void;
  handleSaved: (path: string, revision: string) => void;
  handleRebased: (path: string, revision: string) => void;
  restore: (inspector: {
    begin: () => void;
    accept: (path: string, history: PageEditHistory, links: PageLinks) => void;
  }) => Promise<void>;
  archive: (page: Pick<MemoryArtifactDetail, "path" | "title" | "revision">) => Promise<void>;
  clearRestoreError: () => void;
} {
  const [contentLoading, setContentLoading] = useState(false);
  const [detailCache, setDetailCache] = useState<DetailCache>(() => ({
    generation: 0,
    entries: new Map()
  }));
  const { error: contentError, fail: setContentError } = useMutationState();
  const [contentNotice, setContentNotice] = useState<string | null>(null);
  const [contentRefreshKey, setContentRefreshKey] = useState(0);
  const restoreState = useMutationState();
  const archiveState = useMutationState();
  const restoreGen = useRef(0);
  const mountedRef = useMounted();
  const { setArtifacts, load, beginSummaryRequest, isCurrentSummaryRequest, acceptSummaries } =
    summaries;

  useOnMount(() => () => {
    restoreGen.current += 1;
  });

  if (useDepsChanged([navigationVersion]) && navigationVersion > 0) setContentNotice(null);

  const updateRevision = useCallback(
    (path: string, revision: string) =>
      setArtifacts((cur) => cur.map((a) => (a.path === path ? { ...a, revision } : a))),
    [setArtifacts]
  );

  const selectedPath = selectedArtifact?.path;
  const selectedRevision = selectedArtifact?.revision;
  const selectedPageId = selectedArtifact?.pageId ?? undefined;
  const cachedEntry =
    selectedPath !== undefined && detailCache.generation === contentRefreshKey
      ? detailCache.entries.get(selectedPath)
      : undefined;
  const cachedDetail =
    cachedEntry !== undefined && cachedEntry.revision === selectedRevision ? cachedEntry : null;

  useAsyncWork(
    (signal) => {
      if (selectedPath === undefined) {
        setActiveDetail(null);
        setContentLoading(false);
        return;
      }
      if (cachedDetail !== null) {
        setActiveDetail((cur) => (cur === cachedDetail ? cur : cachedDetail));
        setContentLoading(false);
        setContentError(null);
        return;
      }
      setActiveDetail((cur) => (cur?.path === selectedPath ? cur : null));
      setContentLoading(true);
      setContentError(null);
      readMemoryArtifactDetail(selectedPath, { signal, pageId: selectedPageId })
        .then(({ artifact: detail }) => {
          if (signal.aborted || !mountedRef.current) return;
          setActiveDetail(detail);
          setDetailCache((cur) => putCachedDetail(cur, contentRefreshKey, detail));
          if (detail.revision !== selectedRevision) updateRevision(detail.path, detail.revision);
        })
        .catch((reason: unknown) => {
          if (signal.aborted || !mountedRef.current) return;
          if (isMissingArtifactError(reason)) {
            setArtifacts((cur) => cur.filter((a) => a.path !== selectedPath));
            setDetailCache((cur) => dropCachedDetail(cur, selectedPath));
            if (!mutationPendingRef.current) clearSelection(selectedPath);
            setActiveDetail(null);
            setContentNotice("That memory note changed or disappeared; refreshed the index.");
            void load();
            return;
          }
          setContentError(userErrorText(reason));
        })
        .finally(() => {
          if (!signal.aborted && mountedRef.current) setContentLoading(false);
        });
    },
    [
      cachedDetail,
      clearSelection,
      contentRefreshKey,
      load,
      mountedRef,
      mutationPendingRef,
      selectedPageId,
      selectedPath,
      selectedRevision,
      setActiveDetail,
      setArtifacts,
      setContentError,
      updateRevision
    ]
  );

  const visibleDetail =
    activeDetail != null &&
    selectedArtifact != null &&
    activeDetail.path === selectedArtifact.path &&
    activeDetail.revision === selectedArtifact.revision
      ? activeDetail
      : cachedDetail;

  const restore = async (inspector: {
    begin: () => void;
    accept: (path: string, history: PageEditHistory, links: PageLinks) => void;
  }) => {
    const side = diffEvent && pageEditRestore(diffEvent);
    if (
      !diffEvent ||
      !side ||
      !visibleDetail ||
      visibleDetail.path !== diffEvent.path ||
      visibleDetail.repositoryHead == null ||
      mutationPendingRef.current
    )
      return;
    const notice = side === "before" ? "Undid this change." : "Restored this version.";
    const gen = ++restoreGen.current;
    mutationPendingRef.current = true;
    const gone = () => !mountedRef.current || restoreGen.current !== gen;
    const page = visibleDetail;
    const expectedHead = visibleDetail.repositoryHead;
    await restoreState
      .run(async () => {
        try {
          const { artifact } = await restorePageVersion({
            path: page.path,
            commitId: diffEvent.id,
            side,
            expectedVersion: page.revision,
            expectedHead
          });
          if (gone()) return;
          const { content: _c, editableContent: _e, frontmatter: _f, ...summary } = artifact;
          setArtifacts((cur) => cur.map((a) => (a.path === artifact.path ? summary : a)));
          setActiveDetail(artifact);
          setDetailCache({
            generation: contentRefreshKey,
            entries: new Map([[artifact.path, artifact]])
          });
          setContentError(null);
          setContentNotice(notice);
          setDiffClosing(true);

          const req = beginSummaryRequest();
          inspector.begin();
          const refreshStale = () =>
            req.controller.signal.aborted ||
            !isCurrentSummaryRequest(req) ||
            restoreGen.current !== gen;
          try {
            const [res, history, links] = await Promise.all([
              rebuildMemoryArtifactSummaries({ signal: req.controller.signal }),
              getPageHistory({ path: page.path, limit: 100 }, { signal: req.controller.signal }),
              getPageLinks(
                { path: page.path, limit: 100, offset: 0 },
                { signal: req.controller.signal }
              )
            ]);
            if (refreshStale()) return;
            acceptSummaries(res.artifacts, res.directories);
            inspector.accept(page.path, history, links);
            if (isSelected(page.path)) setActiveDetail(artifact);
          } catch (reason: unknown) {
            if (refreshStale()) return;
            setContentNotice(
              `${notice} Related page data refresh failed: ${userErrorText(reason)}`
            );
            setContentRefreshKey((k) => k + 1);
            void load();
          }
        } catch (reason: unknown) {
          if (gone()) return;
          if (wikiRevisionConflict(reason)) {
            setDetailCache((cur) => dropCachedDetail(cur, page.path));
            setContentRefreshKey((k) => k + 1);
          }
          restoreState.fail(restoreErrorText(reason));
        }
      })
      .finally(() => {
        if (restoreGen.current === gen) mutationPendingRef.current = false;
      });
  };

  const archive = async (page: Pick<MemoryArtifactDetail, "path" | "title" | "revision">) => {
    if (archiveState.busy || restoreState.busy || mutationPendingRef.current) return;
    await archiveState.run(async () => {
      try {
        await archiveMemoryArtifact({ path: page.path, baseRevision: page.revision });
        clearDraft(page.path, page.revision);
        setTabs((cur) => cur.filter((p) => p !== page.path));
        setDetailCache((cur) => dropCachedDetail(cur, page.path));
        setContentRefreshKey((k) => k + 1);
        clearSelection(page.path);
        setActiveDetail((cur) => (cur?.path === page.path ? null : cur));
        setContentNotice(`Archived ${page.title}.`);
        await load();
      } catch (reason: unknown) {
        if (wikiRevisionConflict(reason)) {
          archiveState.fail(
            `Couldn’t archive ${page.title}: the page changed. Review the refreshed page and try again.`
          );
          setContentRefreshKey((k) => k + 1);
        } else {
          archiveState.fail(`Couldn’t archive ${page.title}: ${userErrorText(reason)}`);
        }
      }
    });
  };

  return {
    visibleDetail,
    archiveError: archiveState.error,
    contentLoading,
    contentError,
    contentNotice,
    contentRefreshKey,
    restorePending: restoreState.busy,
    restoreError: restoreState.error,
    pageMutationPending: archiveState.busy || restoreState.busy,
    refresh: () => setContentRefreshKey((k) => k + 1),
    clearNotice: () => setContentNotice(null),
    handleSaved: (path: string, revision: string) => {
      updateRevision(path, revision);
      setContentNotice("Saved memory note.");
      setContentRefreshKey((k) => k + 1);
      void load();
    },
    handleRebased: (path: string, revision: string) => {
      setActiveDetail(null);
      updateRevision(path, revision);
      setContentRefreshKey((k) => k + 1);
    },
    restore,
    archive,
    clearRestoreError: restoreState.reset
  };
}

function restoreErrorText(reason: unknown): string {
  return wikiRevisionConflict(reason)
    ? "Memory changed since you opened this, so nothing was restored. Try again."
    : userErrorText(reason);
}
