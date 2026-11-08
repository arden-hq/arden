import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from "react";
import { isApiStatus } from "@/api/core";
import {
  archiveMemoryArtifact,
  getPageHistory,
  getPageLinks,
  readMemoryArtifactDetail,
  rebuildMemoryArtifactSummaries,
  restorePageMaintenanceChange
} from "@/api/memoryArtifacts";
import { canRestorePageEdit } from "@/features/memory/components/memoryDiff";
import { memoryDocuments } from "@/features/memory/lib/memoryViewCache";
import { clearDraft } from "@/features/memory/lib/draftStore";
import type { MemoryConflict } from "@/features/memory/components/MemoryEditReview";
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

function revisionConflict(reason: unknown): MemoryConflict | null {
  if (!isApiStatus(reason, 409) || !reason.data || typeof reason.data !== "object") return null;
  const detail = (reason.data as { detail?: unknown }).detail;
  if (!detail || typeof detail !== "object") return null;
  const value = detail as {
    error?: unknown;
    current_revision?: unknown;
    current_content?: unknown;
  };
  if (
    value.error !== "page_revision_conflict" ||
    typeof value.current_revision !== "string" ||
    typeof value.current_content !== "string"
  )
    return null;
  return { currentRevision: value.current_revision, currentContent: value.current_content };
}

function restoreFailure(reason: unknown): string {
  return isApiStatus(reason, 409)
    ? "A newer edit prevents automatic restoration."
    : userErrorText(reason);
}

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
}: UseMemoryDocumentOptions) {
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
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      restoreGeneration.current += 1;
    };
  }, []);

  const navigated = useDepsChanged([navigationVersion]);
  if (navigated && navigationVersion > 0) setContentNotice(null);

  const selectedPath = selectedArtifact?.path;
  const selectedRevision = selectedArtifact?.revision;
  useEffect(() => {
    const controller = new AbortController();
    if (selectedPath === undefined) {
      setActiveDetail(null);
      // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- a cache hit settles inside the effect with no request to key; keying the loading flag needs a render-time read of the module cache, which the compiler would memoize (W5-24)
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
    readMemoryArtifactDetail(selectedPath, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        const detail = response.artifact;
        setActiveDetail(detail);
        if (detail.revision !== selectedRevision) onRevision(detail.path, detail.revision);
        memoryDocuments.set(detail, selectedRevision ?? undefined);
      })
      .catch((reason) => {
        if (controller.signal.aborted || !mountedRef.current) return;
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
        if (!controller.signal.aborted && mountedRef.current) setContentLoading(false);
      });
    return () => controller.abort();
  }, [
    contentRefreshKey,
    onMissing,
    onRevision,
    refreshSummaries,
    selectedPath,
    selectedRevision,
    setActiveDetail,
    setContentError
  ]);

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
      if (
        !event ||
        !page ||
        page.path !== event.path ||
        page.repositoryHead == null ||
        !canRestorePageEdit(event, page.revision) ||
        mutationPendingRef.current
      )
        return;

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
          const restored = await restorePageMaintenanceChange({
            path: page.path,
            commitId: event.id,
            expectedVersion: page.revision,
            expectedHead
          });
          if (gone()) return;

          memoryDocuments.invalidatePath(page.path);
          memoryDocuments.set(restored.artifact);
          onRestoreArtifact(restored.artifact);
          setActiveDetail(restored.artifact);
          setContentError(null);
          setContentNotice("Restored Maintenance edit.");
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
            setContentNotice(
              `Restored Maintenance edit. Related page data refresh failed: ${detail}`
            );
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
      setContentError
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
          if (revisionConflict(reason)) {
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
