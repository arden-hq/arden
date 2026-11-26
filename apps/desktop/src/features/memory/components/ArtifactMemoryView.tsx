import { ViewFill } from "@/components/layout/ViewFill";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { useRefReader } from "@/hooks/useRefReader";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import clsx from "clsx";
import { type WikiRenamePlan } from "@/api/wiki";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { SidebarPlacePortal } from "@/components/workspace/SidebarPlaceSlot";
import { NotebookRail } from "@/features/memory/components/NotebookRail";
import {
  loadRailMode,
  persistRailMode,
  type MemoryRailMode
} from "@/features/memory/components/notebookRailMode";
import { MemoryMain } from "@/features/memory/components/MemoryMain";
import { MemoryInspectorPlane } from "@/features/memory/components/MemoryInspectorPlane";
import { MemoryEditReview } from "@/features/memory/components/MemoryEditReview";
import { MemoryDiffOverlay } from "@/features/memory/components/MemoryDiffOverlay";
import { MemoryQuickSwitcher } from "@/features/memory/components/MemoryQuickSwitcher";
import { MemoryDocumentTabs } from "@/features/memory/components/MemoryDocumentTabs";
import { MemoryInstruments } from "@/features/memory/components/MemoryInstruments";
import { WikiRenameDialog } from "@/features/memory/components/WikiRenameDialog";
import { useMemoryVaultReconciliation } from "@/features/memory/hooks/useMemoryVaultReconciliation";
import { useMemoryEditing, REVIEW_STATE_KIND } from "@/features/memory/hooks/useMemoryEditing";
import { useMemoryDocument } from "@/features/memory/hooks/useMemoryDocument";
import { useMemoryInspector } from "@/features/memory/hooks/useMemoryInspector";
import { useInstrumentsFit } from "@/features/memory/hooks/useInstrumentsFit";
import { useMemorySummaries } from "@/features/memory/hooks/useMemorySummaries";
import { useMemoryNavigation } from "@/features/memory/hooks/useMemoryNavigation";
import { useMemoryArtifactUpdates } from "@/features/memory/hooks/useMemoryArtifactUpdates";
import { useMemoryDiffOverlay } from "@/features/memory/hooks/useMemoryDiffOverlay";
import { useMemoryContextMenus } from "@/features/memory/hooks/useMemoryContextMenus";
import { useMemoryTabActions } from "@/features/memory/hooks/useMemoryTabActions";
import { useWikiRename } from "@/features/memory/hooks/useWikiRename";
import { memoryWikiHandlers } from "@/features/memory/lib/wikiResolution";
import { isNotebookResourcePath } from "@/features/memory/lib/notebookIndex";
import {
  buildWorkspaceTree,
  displayTitle,
  withoutTitleDate
} from "@/features/memory/lib/workspaceTree";
import { InlineError } from "@/components/ui/InlineError";
import type { MemoryArtifactDetail } from "@/features/memory/lib/notebookTypes";

export function ArtifactMemoryView(): React.JSX.Element {
  const {
    artifacts,
    setArtifacts,
    directories,
    loading,
    rebuilding,
    error,
    load,
    rebuild: rebuildSummaries,
    beginSummaryRequest,
    isCurrentSummaryRequest,
    acceptSummaries
  } = useMemorySummaries();
  const [activeDetail, setActiveDetail] = useState<MemoryArtifactDetail | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [railMode, setRailMode] = useState<MemoryRailMode>(loadRailMode);
  const [tabs, setTabs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState(0);
  const [workspaceEmpty, setWorkspaceEmpty] = useState(false);

  const layoutRef = useRef<HTMLDivElement>(null);
  const layoutTarget = useRefReader(layoutRef);
  const mutationPendingRef = useRef(false);
  const mutationPending = useRefReader(mutationPendingRef);
  const { diffEvent, diffClosing, setDiffClosing, openDiff, finishDiffExit } = useMemoryDiffOverlay(
    { mutationPending }
  );

  const { collapsed: instrumentsCollapsed, toggle: toggleInstruments } = useInstrumentsFit(
    layoutRef,
    tabs.length
  );

  useAsyncWork(() => load(), [load]);

  const navigableArtifacts = useMemo(
    () => artifacts.filter((artifact) => isNotebookResourcePath(artifact.path)),
    [artifacts]
  );
  const titles = useMemo(
    () => new Map(artifacts.map((artifact) => [artifact.path, displayTitle(artifact)])),
    [artifacts]
  );
  const titleForPath = useCallback((path: string) => titles.get(path), [titles]);
  const tabTitleForPath = useCallback(
    (path: string) => {
      const title = titles.get(path);
      return title === undefined ? undefined : withoutTitleDate(title);
    },
    [titles]
  );
  const workspaceTree = useMemo(
    () => buildWorkspaceTree(navigableArtifacts, directories),
    [directories, navigableArtifacts]
  );
  const openWorkspace = useCallback(() => setWorkspaceEmpty(false), []);
  const {
    selectedPath: selected,
    selectedArtifact: selectedMeta,
    navigationVersion,
    recentPaths,
    navigateTo,
    selectFile,
    clearSelection,
    isSelected
  } = useMemoryNavigation({
    artifacts: navigableArtifacts,
    activeDetail,
    loading,
    activeTab,
    tabs,
    workspaceEmpty,
    layoutRef,
    mutationPendingRef,
    onWorkspaceOpened: openWorkspace
  });

  const {
    updateArtifactRevision,
    removeMissingArtifact,
    replaceRestoredArtifact,
    closeDiffAfterRestore,
    handleArchived
  } = useMemoryArtifactUpdates({
    setArtifacts,
    setTabs,
    setDiffClosing,
    mutationPendingRef,
    clearSelection
  });
  const {
    visibleDetail,
    archiveError,
    contentLoading,
    contentError,
    contentNotice,
    contentRefreshKey,
    restorePending,
    restoreError,
    pageMutationPending,
    invalidate: invalidateDetail,
    clearCache: clearDetailCache,
    refresh: refreshDetail,
    retry: retryDetail,
    clearNotice: clearContentNotice,
    handleSaved: handleMemorySaved,
    handleRebased: handleMemoryRebased,
    restore: restoreDocument,
    archive: archiveDocument,
    clearRestoreError
  } = useMemoryDocument({
    selectedArtifact: selectedMeta,
    navigationVersion,
    activeDetail,
    setActiveDetail,
    mutationPendingRef,
    diffEvent,
    onRevision: updateArtifactRevision,
    onMissing: removeMissingArtifact,
    onRestoreArtifact: replaceRestoredArtifact,
    onArchived: handleArchived,
    refreshSummaries: load,
    beginSummaryRequest,
    isCurrentSummaryRequest,
    acceptSummaries,
    closeDiff: closeDiffAfterRestore,
    isSelected
  });

  const {
    editing,
    review: editReview,
    reviewClosing,
    editPending,
    reviewPending,
    error: editError,
    reviewPresentation,
    beginEditing,
    closeEditor,
    changeDraft,
    saveFrontmatter,
    finishReviewExit,
    returnFromReview: returnFromEditReview,
    rebaseConflict,
    applyReview: applyEditReview
  } = useMemoryEditing({
    detail: activeDetail,
    visibleDetail,
    selectedPath: selectedMeta?.path ?? null,
    layoutRef,
    mutationPendingRef,
    onSaved: handleMemorySaved,
    onRebased: handleMemoryRebased
  });

  const {
    open: inspectorOpen,
    pane: inspectorPane,
    detail: inspectorDetail,
    detailIsCurrent: inspectorDetailIsCurrent,
    links: currentPageLinks,
    history: currentPageHistory,
    linksLoading,
    historyLoading,
    linkError,
    historyError,
    setVisible: setInspectorVisibility,
    openPane: openInspectorPane,
    retryLinks,
    beginExternalRefresh: beginInspectorRefresh,
    acceptExternalRefresh: acceptInspectorRefresh
  } = useMemoryInspector({
    selectedPath: selectedMeta?.path ?? null,
    activeDetail,
    visibleDetail,
    contentRefreshKey
  });

  const onRenamed = useCallback(
    (plan: WikiRenamePlan) => {
      clearDetailCache();
      void load(() => navigateTo(plan.newPath, null));
    },
    [clearDetailCache, load, navigateTo]
  );
  const rename = useWikiRename(onRenamed);
  const openRename = rename.open;

  useShortcut("openMemoryPage", (event) => {
    if (editing != null || reviewPending) return false;
    event.preventDefault();
    setSwitcherOpen(true);
    return true;
  });

  useMemoryVaultReconciliation({
    selectedPath: selectedMeta?.path ?? null,
    invalidateDetail,
    refreshSelectedDetail: refreshDetail,
    refreshSummaries: load
  });

  const wikiHandlers = useMemo(
    () => memoryWikiHandlers(currentPageLinks, navigableArtifacts, navigateTo),
    [navigableArtifacts, currentPageLinks, navigateTo]
  );

  const rebuild = () => {
    clearContentNotice();
    rebuildSummaries();
  };

  const { switchTab, closeTabs, closeTab } = useMemoryTabActions({
    tabs,
    setTabs,
    activeTab,
    setActiveTab,
    setWorkspaceEmpty,
    currentPath: selectedMeta?.path ?? selected,
    mutationPending,
    navigateTo,
    clearSelection,
    hideInspector: () => setInspectorVisibility(false)
  });
  const {
    tabContextMenu,
    setTabContextMenu,
    pageContextMenu,
    setPageContextMenu,
    pageMenuEntries,
    pageContextEntries,
    tabContextEntries,
    openTabContextMenu
  } = useMemoryContextMenus({
    artifacts,
    visibleDetail,
    editing,
    reviewPending,
    pageMutationPending,
    mutationPendingRef,
    beginEditing,
    openRename,
    archiveDocument,
    closeTabs,
    switchTab
  });
  const selectRailMode = useCallback((mode: MemoryRailMode) => {
    if (mutationPendingRef.current) return;
    setRailMode(mode);
    persistRailMode(mode);
  }, []);

  return (
    <>
      <div
        ref={layoutRef}
        data-memory-layout="notebook"
        className={clsx(
          "memory-ws",
          instrumentsCollapsed && "instruments-collapsed",
          editing && !editReview && "note-editing"
        )}
      >
        <div className="memory-focus-cache">
          <div className="memory-focus-plane" inert={editReview || diffEvent ? true : undefined}>
            <SidebarPlacePortal>
              <div data-memory-zone="rail" className="memory-place-host">
                <NotebookRail
                  mode={railMode}
                  tree={workspaceTree}
                  allNotes={navigableArtifacts}
                  selectedPath={selectedMeta?.path ?? null}
                  loading={loading}
                  error={error}
                  rebuilding={rebuilding}
                  navigationDisabled={reviewPending}
                  onModeChange={selectRailMode}
                  onSelect={selectFile}
                  onRetry={() => void load()}
                  onRebuild={rebuild}
                  pageMenu={(artifact, open) => pageMenuEntries(artifact, { open })}
                />
              </div>
            </SidebarPlacePortal>

            <ViewFill place="column" memoryZone="workspace">
              {archiveError && (
                <NoticeSlot kind="memory-review">
                  <InlineError>{archiveError}</InlineError>
                </NoticeSlot>
              )}
              {tabs.length > 0 && (
                <MemoryDocumentTabs
                  paths={tabs}
                  titleForPath={tabTitleForPath}
                  activeIndex={activeTab}
                  disabled={reviewPending}
                  onSelect={switchTab}
                  onClose={closeTab}
                  onOpenContextMenu={openTabContextMenu}
                />
              )}

              <ContextMenu
                state={tabContextMenu}
                onClose={() => setTabContextMenu(null)}
                entries={tabContextEntries}
              />
              <ContextMenu
                state={pageContextMenu}
                onClose={() => setPageContextMenu(null)}
                entries={pageContextEntries}
                ariaLabel="Page actions"
              />

              {!workspaceEmpty && (
                <MemoryInstruments
                  collapsed={instrumentsCollapsed}
                  onToggleCollapsed={toggleInstruments}
                  inspectorOpen={inspectorOpen}
                  inspectorPane={inspectorPane}
                  setInspectorVisibility={setInspectorVisibility}
                  openInspectorPane={openInspectorPane}
                  outgoingLinks={currentPageLinks?.totalOutgoing ?? 0}
                  reviewPending={reviewPending}
                  editing={Boolean(editing)}
                  reviewing={Boolean(editReview)}
                  detail={visibleDetail}
                  pageMutationPending={pageMutationPending}
                  beginEditing={beginEditing}
                  closeEditor={closeEditor}
                  openPageMenu={setPageContextMenu}
                />
              )}
              <MemoryMain
                labelledBy={tabs.length > 0 ? `memory-note-tab-${activeTab}` : undefined}
                pageKey={selectedMeta?.path ?? "empty"}
                workspaceEmpty={workspaceEmpty}
                editor={
                  editing
                    ? {
                        path: editing.path,
                        title: titleForPath(editing.path) ?? editing.path,
                        baseContent: editing.baseContent,
                        value: editing.draftContent,
                        saving: editPending,
                        error: editError,
                        onClose: closeEditor,
                        onChange: changeDraft
                      }
                    : null
                }
                note={{
                  summary: selectedMeta,
                  detail: visibleDetail,
                  listLoading: loading,
                  contentLoading,
                  contentNotice,
                  contentError,
                  wikiHandlers,
                  onFrontmatterChange:
                    visibleDetail?.editable && visibleDetail.editableContent != null
                      ? saveFrontmatter
                      : undefined,
                  onRetry: () => {
                    if (selectedMeta) retryDetail(selectedMeta.path);
                  }
                }}
              />
            </ViewFill>

            <MemoryInspectorPlane
              open={inspectorOpen}
              pane={inspectorPane}
              layoutTarget={layoutTarget}
              onClose={() => setInspectorVisibility(false)}
              inspector={
                inspectorDetail
                  ? {
                      page: inspectorDetail,
                      links: currentPageLinks,
                      history: currentPageHistory,
                      linksLoading: linksLoading || !inspectorDetailIsCurrent,
                      historyLoading: historyLoading || !inspectorDetailIsCurrent,
                      linkError: inspectorDetailIsCurrent ? linkError : null,
                      historyError: inspectorDetailIsCurrent ? historyError : null,
                      navigationDisabled: reviewPending || !inspectorDetailIsCurrent,
                      titleForPath,
                      onNavigate: navigateTo,
                      onRetryLinks: retryLinks,
                      onOpenDiff: (event, trigger) => {
                        void openDiff(event, trigger, clearRestoreError);
                      }
                    }
                  : null
              }
            />
            <MemoryQuickSwitcher
              open={switcherOpen}
              artifacts={navigableArtifacts}
              recentPaths={recentPaths}
              onClose={() => setSwitcherOpen(false)}
              onSelect={(path) => {
                setSwitcherOpen(false);
                navigateTo(path, null);
              }}
            />
          </div>
        </div>

        {diffEvent && (
          <MemoryDiffOverlay
            event={diffEvent}
            path={diffEvent.path}
            open={!diffClosing}
            restorePending={restorePending}
            restoreError={restoreError}
            onRestore={
              visibleDetail?.path === diffEvent.path && visibleDetail.repositoryHead != null
                ? () => {
                    void restoreDocument({
                      begin: beginInspectorRefresh,
                      accept: acceptInspectorRefresh
                    });
                  }
                : undefined
            }
            onOpenChange={(open) => setDiffClosing(!open)}
            onExitComplete={() => {
              finishDiffExit(clearRestoreError);
            }}
          />
        )}

        {editReview && reviewPresentation && (
          <MemoryEditReview
            kind={editReview.kind}
            reviewId={
              editReview.kind === REVIEW_STATE_KIND.preview
                ? editReview.preview.id
                : `conflict:${editReview.conflict.currentRevision}`
            }
            path={reviewPresentation.path}
            baseContent={reviewPresentation.baseContent}
            draftContent={reviewPresentation.draftContent}
            conflict={
              editReview.kind === REVIEW_STATE_KIND.conflict ? editReview.conflict : undefined
            }
            pending={reviewPending}
            error={editError}
            closing={reviewClosing}
            onExitComplete={finishReviewExit}
            onApply={() => void applyEditReview()}
            onCancel={returnFromEditReview}
            onRebase={rebaseConflict}
          />
        )}
      </div>
      <WikiRenameDialog
        step={rename.step}
        pending={rename.pending}
        error={rename.error}
        onClose={rename.close}
        onEdit={rename.edit}
        onPreview={(ask) => void rename.preview(ask)}
        onConfirm={(review) => void rename.confirm(review)}
      />
    </>
  );
}
