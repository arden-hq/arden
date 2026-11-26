import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from "react";
import { wikiRevisionConflict } from "@/api/wiki";
import { archiveMemoryArtifact, getPageHistory, restorePageVersion } from "@/api/memoryPageEdits";
import { getPageLinks } from "@/api/memoryPageLinks";
import { readMemoryArtifactDetail, rebuildMemoryArtifactSummaries } from "@/api/memoryArtifacts";
import { pageEditRestore } from "@/features/memory/components/memoryDiff";
import { memoryDocuments } from "@/features/memory/lib/memoryViewCache";
import { clearDraft } from "@/features/memory/lib/draftStore";
import type {
  MemoryArtifactDetail,
  MemoryArtifactSummary,
  PageEditEvent,
  PageEditHistory,
  PageLinks
} from "@/features/memory/lib/notebookTypes";
import { isMissingArtifactError } from "@/features/memory/lib/wikiResolution";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";
import type { SummaryRequest } from "@/features/memory/hooks/useMemorySummaries";
import { useOnMount } from "@/lib/react/useOnMount";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMounted } from "@/lib/react/useMounted";
import { WIKI_RESTORE_SIDE } from "@/lib/protocolValues/wiki";

interface UseMemoryDocumentOptions {
  selectedArtifact: MemoryArtifactSummary | null;
  navigationVersion: number;
  activeDetail: MemoryArtifactDetail | null;
  setActiveDetail: Dispatch<SetStateAction<MemoryArtifactDetail | null>>;
  mutationPendingRef: RefObject<boolean>;
  diffEvent: PageEditEvent | null;
  onRevision: (path: string, revision: string) => void;
  onMissing: (path: string) => void;
  onRestoreArtifact: (artifact: MemoryArtifactDetail) => void;
  onArchived: (path: string) => void;
  refreshSummaries: () => Promise<boolean>;
  beginSummaryRequest: () => SummaryRequest;
  isCurrentSummaryRequest: (request: SummaryRequest) => boolean;
  acceptSummaries: (artifacts: MemoryArtifactSummary[], directories?: string[]) => void;
  closeDiff: () => void;
  isSelected: (path: string) => boolean;
}

interface InspectorRefresh {
  begin: () => void;
  accept: (path: string, history: PageEditHistory, links: PageLinks) => void;
}

function restoreFailure(reason: unknown): string {
  return wikiRevisionConflict(reason)
    ? "Memory changed since you opened this, so nothing was restored. Try again."
    : userErrorText(reason);
}

export type UseMemoryDocumentResult = {
  visibleDetail: MemoryArtifactDetail | null;
  archiveError: string | null;
  contentLoading: boolean;
  contentError: string | null;
  contentNotice: string | null;
  contentRefreshKey: number;
  restorePending: boolean;
  restoreError: string | null;
  pageMutationPending: boolean;
  invalidate: (path: string) => void;
  clearCache: () => void;
  refresh: () => void;
  retry: (path: string) => void;
  clearNotice: () => void;
  handleSaved: (path: string, revision: string) => void;
  handleRebased: (path: string, revision: string) => void;
  restore: (inspector: InspectorRefresh) => Promise<void>;
  archive: (page: Pick<MemoryArtifactDetail, "path" | "title" | "revision">) => Promise<void>;
  clearRestoreError: () => void;
};

export function useMemoryDocument({
  selectedArtifact,
  navigationVersion,
  activeDetail,
  setActiveDetail,
  mutationPendingRef,
  diffEvent,
  onRevision,
  onMissing,
  onRestoreArtifact,
  onArchived,
  refreshSummaries,
  beginSummaryRequest,
  isCurrentSummaryRequest,
  acceptSummaries,
  closeDiff,
  isSelected
}: UseMemoryDocumentOptions): UseMemoryDocumentResult {
  const [contentLoading, setContentLoading] = useState(false);
  const { error: contentError, fail: setContentError } = useMutationState();
  const [contentNotice, setContentNotice] = useState<string | null>(null);
  const [contentRefreshKey, setContentRefreshKey] = useState(0);
  const {
    busy: restorePending,
    error: restoreError,
    fail: setRestoreError,
    run: runRestore,
    reset: clearRestoreError
  } = useMutationState();
  const {
    busy: archivePending,
    error: archiveError,
    fail: setArchiveError,
    run: runArchive
  } = useMutationState();
  const restoreGeneration = useRef(0);
  const mountedRef = useMounted();

  useOnMount(() => () => {
    restoreGeneration.current += 1;
  });

  const navigated = useDepsChanged([navigationVersion]);
  if (navigated && navigationVersion > 0) setContentNotice(null);

  const selectedPath = selectedArtifact?.path;
  const selectedRevision = selectedArtifact?.revision;
  useAsyncWork(
    (signal) => {
      if (selectedPath === undefined) {
        setActiveDetail(null);
        setContentLoading(false);
        return;
      }
      const cached = memoryDocuments.get(selectedPath, selectedRevision);
      if (cached) {
        setActiveDetail(cached);
        setContentError(null);
        setContentLoading(false);
        return;
      }
      setActiveDetail((current) => (current?.path === selectedPath ? current : null));
      setContentLoading(true);
      setContentError(null);
      readMemoryArtifactDetail(selectedPath, { signal })
        .then((response) => {
          if (signal.aborted || !mountedRef.current) return;
          const detail = response.artifact;
          setActiveDetail(detail);
          if (detail.revision !== selectedRevision) onRevision(detail.path, detail.revision);
          memoryDocuments.set(detail, selectedRevision ?? undefined);
        })
        .catch((reason) => {
          if (signal.aborted || !mountedRef.current) return;
          if (isMissingArtifactError(reason)) {
            onMissing(selectedPath);
            setActiveDetail(null);
            setContentNotice("That memory note changed or disappeared; refreshed the index.");
            void refreshSummaries();
            return;
          }
          setContentError(userErrorText(reason));
        })
        .finally(() => {
          if (!signal.aborted && mountedRef.current) setContentLoading(false);
        });
    },
    [
      contentRefreshKey,
      onMissing,
      onRevision,
      refreshSummaries,
      selectedPath,
      selectedRevision,
      setActiveDetail,
      setContentError,
      mountedRef
    ]
  );

  const visibleDetail =
    activeDetail != null &&
    selectedArtifact != null &&
    activeDetail.path === selectedArtifact.path &&
    activeDetail.revision === selectedArtifact.revision
      ? activeDetail
      : null;

  const invalidate = useCallback((path: string) => {
    memoryDocuments.invalidatePath(path);
  }, []);

  const refresh = useCallback(() => {
    setContentRefreshKey((key) => key + 1);
  }, []);

  const retry = useCallback((path: string) => {
    memoryDocuments.invalidatePath(path);
    setContentRefreshKey((key) => key + 1);
  }, []);

  const handleSaved = useCallback(
    (path: string, revision: string) => {
      memoryDocuments.invalidatePath(path);
      onRevision(path, revision);
      setContentNotice("Saved memory note.");
      setContentRefreshKey((key) => key + 1);
      void refreshSummaries();
    },
    [onRevision, refreshSummaries]
  );

  const handleRebased = useCallback(
    (path: string, revision: string) => {
      memoryDocuments.invalidatePath(path);
      setActiveDetail(null);
      onRevision(path, revision);
      setContentRefreshKey((key) => key + 1);
    },
    [onRevision, setActiveDetail]
  );

  const restore = useCallback(
    async (inspector: InspectorRefresh) => {
      const event = diffEvent;
      const page = visibleDetail;
      const side = event && pageEditRestore(event);
      if (
        !event ||
        !side ||
        !page ||
        page.path !== event.path ||
        page.repositoryHead == null ||
        mutationPendingRef.current
      )
        return;
      const restoredNotice =
        side === WIKI_RESTORE_SIDE.before ? "Undid this change." : "Restored this version.";

      const generation = ++restoreGeneration.current;
      mutationPendingRef.current = true;
      const gone = () => !mountedRef.current || restoreGeneration.current !== generation;
      const refreshGone = (request: ReturnType<typeof beginSummaryRequest>) =>
        request.controller.signal.aborted ||
        !isCurrentSummaryRequest(request) ||
        restoreGeneration.current !== generation;
      const expectedHead = page.repositoryHead;
      const perform = async (): Promise<void> => {
        try {
          const restored = await restorePageVersion({
            path: page.path,
            commitId: event.id,
            side,
            expectedVersion: page.revision,
            expectedHead
          });
          if (gone()) return;

          memoryDocuments.invalidatePath(page.path);
          memoryDocuments.set(restored.artifact);
          onRestoreArtifact(restored.artifact);
          setActiveDetail(restored.artifact);
          setContentError(null);
          setContentNotice(restoredNotice);
          closeDiff();

          const refreshRequest = beginSummaryRequest();
          inspector.begin();
          try {
            const [summaries, history, links] = await Promise.all([
              rebuildMemoryArtifactSummaries({ signal: refreshRequest.controller.signal }),
              getPageHistory(
                { path: page.path, limit: 100 },
                { signal: refreshRequest.controller.signal }
              ),
              getPageLinks(
                { path: page.path, limit: 100, offset: 0 },
                { signal: refreshRequest.controller.signal }
              )
            ]);
            if (refreshGone(refreshRequest)) return;

            acceptSummaries(summaries.artifacts, summaries.directories);
            inspector.accept(page.path, history, links);
            memoryDocuments.set(restored.artifact);
            if (isSelected(page.path)) {
              setActiveDetail(restored.artifact);
            }
          } catch (reason) {
            if (refreshGone(refreshRequest)) return;
            const detail = userErrorText(reason);
            setContentNotice(`${restoredNotice} Related page data refresh failed: ${detail}`);
            setContentRefreshKey((key) => key + 1);
            void refreshSummaries();
          }
        } catch (reason) {
          if (gone()) return;
          setRestoreError(restoreFailure(reason));
        }
      };
      await runRestore(perform).finally(() => {
        if (restoreGeneration.current === generation) mutationPendingRef.current = false;
      });
    },
    [
      acceptSummaries,
      beginSummaryRequest,
      closeDiff,
      diffEvent,
      isCurrentSummaryRequest,
      isSelected,
      mutationPendingRef,
      onRestoreArtifact,
      refreshSummaries,
      runRestore,
      setActiveDetail,
      setRestoreError,
      visibleDetail,
      setContentError,
      mountedRef
    ]
  );

  const archive = useCallback(
    async (page: Pick<MemoryArtifactDetail, "path" | "title" | "revision">) => {
      if (archivePending || restorePending || mutationPendingRef.current) return;
      const perform = async (): Promise<void> => {
        try {
          await archiveMemoryArtifact({
            path: page.path,
            baseRevision: page.revision
          });
          clearDraft(page.path, page.revision);
          memoryDocuments.invalidatePath(page.path);
          onArchived(page.path);
          setActiveDetail((current) => (current?.path === page.path ? null : current));
          setContentNotice(`Archived ${page.title}.`);
          await refreshSummaries();
        } catch (reason) {
          if (wikiRevisionConflict(reason)) {
            setArchiveError(
              `Couldn’t archive ${page.title}: the page changed. Review the refreshed page and try again.`
            );
            memoryDocuments.invalidatePath(page.path);
            setContentRefreshKey((key) => key + 1);
          } else {
            setArchiveError(`Couldn’t archive ${page.title}: ${userErrorText(reason)}`);
          }
        }
      };
      await runArchive(perform);
    },
    [
      runArchive,
      archivePending,
      mutationPendingRef,
      onArchived,
      refreshSummaries,
      restorePending,
      setActiveDetail,
      setArchiveError
    ]
  );

  const clearCache = useCallback(() => memoryDocuments.clear(), []);
  const clearNotice = useCallback(() => setContentNotice(null), []);

  return {
    visibleDetail,
    archiveError,
    contentLoading,
    contentError,
    contentNotice,
    contentRefreshKey,
    restorePending,
    restoreError,
    pageMutationPending: archivePending || restorePending,
    invalidate,
    clearCache,
    refresh,
    retry,
    clearNotice,
    handleSaved,
    handleRebased,
    restore,
    archive,
    clearRestoreError
  };
}
