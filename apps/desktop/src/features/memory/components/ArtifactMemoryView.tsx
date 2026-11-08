import { EmptyMessage } from "@/components/layout/EmptyMessage";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import type { MenuEntry } from "@/lib/menu/model";
import { Skeleton } from "@/components/ui/Skeleton";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { shortcutLabel } from "@/lib/shell/shortcuts";
import { resolveMemoryPath } from "@/api/memoryPath";
import { useRefReader } from "@/hooks/useRefReader";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { MOTION, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import type { WikiRenameApproval } from "@/api/wiki";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { SidebarPlacePortal } from "@/components/workspace/SidebarPlaceSlot";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { NotebookRail } from "@/features/memory/components/NotebookRail";
import {
  loadRailMode,
  persistRailMode,
  type MemoryRailMode
} from "@/features/memory/components/notebookRailMode";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { localWidth } from "@/hooks/useDragWidth";
import { MemoryNote } from "@/features/memory/components/MemoryNote";
import { MemoryInspector } from "@/features/memory/components/MemoryInspector";
import { MemoryEditor } from "@/features/memory/components/MemoryEditor";
import { MemoryEditReview } from "@/features/memory/components/MemoryEditReview";
import { MemoryDiffOverlay } from "@/features/memory/components/MemoryDiffOverlay";
import { MemoryQuickSwitcher } from "@/features/memory/components/MemoryQuickSwitcher";
import { MemoryDocumentTabs } from "@/features/memory/components/MemoryDocumentTabs";
import {
  MemoryInstruments,
  type MemoryPageContextMenuState
} from "@/features/memory/components/MemoryInstruments";
import { WikiRenameDialogs } from "@/features/memory/components/WikiRenameDialogs";
import { useMemoryVaultReconciliation } from "@/features/memory/hooks/useMemoryVaultReconciliation";
import { useMemoryEditing } from "@/features/memory/hooks/useMemoryEditing";
import { useMemoryDocument } from "@/features/memory/hooks/useMemoryDocument";
import { useMemoryInspector } from "@/features/memory/hooks/useMemoryInspector";
import { useInstrumentsFit } from "@/features/memory/hooks/useInstrumentsFit";
import { useMemorySummaries } from "@/features/memory/hooks/useMemorySummaries";
import { useMemoryNavigation } from "@/features/memory/hooks/useMemoryNavigation";
import { useWikiRenameApprovals } from "@/features/memory/hooks/useWikiRenameApprovals";
import { memoryWikiHandlers } from "@/features/memory/lib/wikiResolution";
import { isNotebookResourcePath } from "@/features/memory/lib/notebookIndex";
import {
  buildWorkspaceTree,
  displayTitle,
  withoutTitleDate
} from "@/features/memory/lib/workspaceTree";
import {
  planMemoryTabClose,
  planMemoryTabOpen,
  type MemoryTabCloseAction
} from "@/features/memory/lib/tabContext";
import { memoryPageMenuEntries } from "@/actions/memoryMenu";
import { InlineError } from "@/components/ui/InlineError";
import type {
  MemoryArtifactDetail,
  MemoryArtifactSummary,
  PageEditEvent
} from "@/features/memory/lib/notebookTypes";

const CTX_WIDTH = localWidth("arden.desktop.memory.ctxWidth", 296);
const MEMORY_PAGE_SWAP_VARIANTS = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: ROUTE_FADE_TRANSITION },
  exit: { opacity: 0, pointerEvents: "none" as const, transition: ROUTE_FADE_TRANSITION }
} as const;

interface MemoryTabContextMenuState extends ContextMenuPosition {
  index: number;
  path: string;
}

export function ArtifactMemoryView() {
  const reduce = useReducedMotionConfig();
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
  const [diffEvent, setDiffEvent] = useState<PageEditEvent | null>(null);
  const [diffClosing, setDiffClosing] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [railMode, setRailMode] = useState<MemoryRailMode>(loadRailMode);
  const [tabs, setTabs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState(0);
  const [workspaceEmpty, setWorkspaceEmpty] = useState(false);
  const [tabContextMenu, setTabContextMenu] = useState<MemoryTabContextMenuState | null>(null);
  const [pageContextMenu, setPageContextMenu] = useState<MemoryPageContextMenuState | null>(null);

  const layoutRef = useRef<HTMLDivElement>(null);
  const layoutTarget = useRefReader(layoutRef);
  const mutationPendingRef = useRef(false);
  const mutationPending = useRefReader(mutationPendingRef);
  const diffReturnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (diffEvent || !diffReturnFocus.current) return;
    const returnFocus = diffReturnFocus.current;
    const timer = window.setTimeout(() => {
      diffReturnFocus.current = null;
      if (!returnFocus.isConnected || returnFocus.closest("[inert]")) return;
      returnFocus.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [diffEvent]);

  const { collapsed: instrumentsCollapsed, toggle: toggleInstruments } = useInstrumentsFit(
    layoutRef,
    tabs.length
  );

  useEffect(() => {
    void load();
  }, [load]);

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

  const updateArtifactRevision = useCallback(
    (path: string, revision: string) => {
      setArtifacts((current) =>
        current.map((artifact) => (artifact.path === path ? { ...artifact, revision } : artifact))
      );
    },
    [setArtifacts]
  );

  const removeMissingArtifact = useCallback(
    (path: string) => {
      setArtifacts((current) => current.filter((artifact) => artifact.path !== path));
      if (!mutationPendingRef.current) clearSelection(path);
    },
    [clearSelection, setArtifacts]
  );

  const replaceRestoredArtifact = useCallback(
    (detail: MemoryArtifactDetail) => {
      setArtifacts((current) =>
        current.map((artifact) => {
          if (artifact.path !== detail.path) return artifact;
          const {
            content: _content,
            editableContent: _editableContent,
            frontmatter: _frontmatter,
            ...summary
          } = detail;
          return summary;
        })
      );
    },
    [setArtifacts]
  );

  const closeDiffAfterRestore = useCallback(() => setDiffClosing(true), []);
  const handleArchived = useCallback(
    (path: string) => {
      setTabs((current) => current.filter((tabPath) => tabPath !== path));
      clearSelection(path);
    },
    [clearSelection]
  );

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

  const openDiff = useCallback(
    (event: PageEditEvent, trigger: HTMLElement) => {
      if (mutationPendingRef.current) return;
      if (!diffEvent) diffReturnFocus.current = trigger;
      setDiffClosing(false);
      clearRestoreError();
      setDiffEvent(event);
    },
    [clearRestoreError, diffEvent]
  );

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

  const onRenameResolved = useCallback(
    (approval: WikiRenameApproval) => {
      if (approval.status !== "accepted") return;
      clearDetailCache();
      void load(() => navigateTo(approval.newPath, null));
    },
    [clearDetailCache, load, navigateTo]
  );
  const {
    draft: renameDraft,
    openDraft: openRenameDraft,
    cancelDraft: cancelRenameDraft,
    activeApproval: activeRenameApproval,
    pending: renamePending,
    error: renameError,
    reconciliationRequired: renameReconciliationRequired,
    verification: renameVerification,
    request: requestRename,
    reconcile: reconcileRename,
    resolve: resolveRename
  } = useWikiRenameApprovals(onRenameResolved);
  const renameBlocked = renameDraft != null || activeRenameApproval != null;
  const availabilityError = renameVerification === "error" ? renameError : null;
  const retryAvailabilityChecks = () => {
    if (renameVerification === "error") void reconcileRename();
  };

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

  const pageMenuEntries = useCallback(
    (
      page: Pick<
        MemoryArtifactSummary,
        "path" | "title" | "editable" | "pageId" | "repositoryHead"
      > & { revision: string | null },
      { open, local }: { open?: () => void; local?: MenuEntry[] } = {}
    ): MenuEntry[] => {
      const { pageId, repositoryHead, revision } = page;
      const onScreen = visibleDetail?.path === page.path ? visibleDetail : null;
      return memoryPageMenuEntries({
        path: page.path,
        writable: page.editable && !pageMutationPending && !reviewPending,
        verbs: {
          open,
          edit: onScreen && onScreen.editableContent != null && !editing ? beginEditing : undefined,
          rename:
            pageId && repositoryHead != null && revision != null
              ? () =>
                  openRenameDraft({
                    pageId,
                    oldPath: page.path,
                    oldTitle: page.title,
                    expectedVersion: revision,
                    expectedHead: repositoryHead
                  })
              : undefined,
          archive:
            revision != null
              ? () => void archiveDocument({ path: page.path, title: page.title, revision })
              : undefined
        },
        local
      });
    },
    [
      archiveDocument,
      beginEditing,
      editing,
      openRenameDraft,
      pageMutationPending,
      reviewPending,
      visibleDetail
    ]
  );

  const pageContextEntries = useMemo<MenuEntry[]>(
    () => (pageContextMenu ? pageMenuEntries(pageContextMenu.page) : []),
    [pageContextMenu, pageMenuEntries]
  );

  useLayoutEffect(() => {
    const path = selectedMeta?.path ?? selected;
    if (!path) return;
    const plan = planMemoryTabOpen(tabs, activeTab, path);
    if (!plan.changed) return;
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- the tab strip follows the selected page from a layout effect; useMemoryNavigation's layout effects read the tabs in the same commit
    if (plan.tabs.length !== tabs.length) setTabs(plan.tabs);
    if (plan.activeTab !== activeTab) setActiveTab(plan.activeTab);
  }, [activeTab, selected, selectedMeta?.path, tabs]);

  const switchTab = useCallback(
    (index: number) => {
      if (index === activeTab || mutationPending()) return;
      const target = tabs[index];
      if (!target) return;
      setActiveTab(index);
      navigateTo(target, null);
    },
    [activeTab, mutationPending, navigateTo, tabs]
  );

  const closeTabs = useCallback(
    (targetIndex: number, action: MemoryTabCloseAction) => {
      if (mutationPending()) return;
      const plan = planMemoryTabClose(tabs, activeTab, targetIndex, action);
      if (!plan.changed) return;

      const nextPath = plan.tabs[plan.activeTab];
      if (plan.empty || nextPath === undefined) {
        setTabs([]);
        setActiveTab(0);
        setWorkspaceEmpty(true);
        clearSelection();
        setInspectorVisibility(false);
        return;
      }

      const currentPath = selectedMeta?.path ?? selected;
      setTabs(plan.tabs);
      setActiveTab(plan.activeTab);
      if (nextPath !== currentPath) navigateTo(nextPath, null);
    },
    [
      activeTab,
      clearSelection,
      mutationPending,
      navigateTo,
      selected,
      selectedMeta?.path,
      setInspectorVisibility,
      tabs
    ]
  );

  const closeTab = useCallback(
    (index: number) => {
      closeTabs(index, "close-tab");
    },
    [closeTabs]
  );

  const openTabContextMenu = useCallback(
    (
      index: number,
      path: string,
      trigger: HTMLElement,
      source: ContextMenuPosition["source"],
      x: number,
      y: number
    ) => {
      if (mutationPendingRef.current) return;
      setTabContextMenu({ index, path, trigger, source, x, y });
    },
    []
  );

  const tabContextEntries = useMemo<MenuEntry[]>(() => {
    if (!tabContextMenu) return [];
    const { index, path } = tabContextMenu;
    const page = visibleDetail?.path === path ? visibleDetail : resolveMemoryPath(artifacts, path);
    const close: MenuEntry[] = [
      {
        id: "close-tab",
        label: "Close tab",
        shortcut: shortcutLabel("closeMemoryTab"),
        run: () => closeTabs(index, "close-tab")
      },
      {
        id: "close-others",
        label: "Close other tabs",
        run: () => closeTabs(index, "close-others")
      },
      {
        id: "close-right",
        label: "Close tabs to the right",
        run: () => closeTabs(index, "close-right")
      },
      { id: "close-all", label: "Close all tabs", run: () => closeTabs(index, "close-all") }
    ];
    return page
      ? pageMenuEntries(page, { open: () => switchTab(index), local: close })
      : memoryPageMenuEntries({
          path,
          writable: false,
          verbs: { open: () => switchTab(index) },
          local: close
        });
  }, [artifacts, closeTabs, pageMenuEntries, switchTab, tabContextMenu, visibleDetail]);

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
            {/* The notebook list is the sidebar's Memory place (owner-approved
          draft, 2026-09-26): it draws under the sidebar's tabs, and this page
          keeps the tree, the selection and the review guard. */}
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

            <div data-memory-zone="workspace" className="mw-doc">
              {archiveError && (
                <NoticeSlot kind="memory-review">
                  <InlineError>{archiveError}</InlineError>
                </NoticeSlot>
              )}
              {availabilityError && !renameBlocked && (
                <NoticeSlot kind="memory-review">
                  <InlineError onRetry={retryAvailabilityChecks}>{availabilityError}</InlineError>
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
              <main
                id="memory-note-panel"
                aria-label={editing ? "Memory editor" : "Memory note"}
                aria-labelledby={tabs.length > 0 ? `memory-note-tab-${activeTab}` : undefined}
                className="mw-main relative flex-1 overflow-hidden"
              >
                {editing ? (
                  <div className="absolute inset-0 min-h-0">
                    <MemoryEditor
                      path={editing.path}
                      title={titleForPath(editing.path) ?? editing.path}
                      baseContent={editing.baseContent}
                      value={editing.draftContent}
                      saving={editPending}
                      error={editError}
                      onClose={closeEditor}
                      onChange={changeDraft}
                    />
                  </div>
                ) : (
                  <AnimatePresence initial={false} mode="sync">
                    <motion.div
                      key={selectedMeta?.path ?? "empty"}
                      variants={MEMORY_PAGE_SWAP_VARIANTS}
                      className="absolute inset-0 min-h-0"
                      initial={reduce ? false : "enter"}
                      animate="center"
                      exit={
                        reduce ? { opacity: 0, transition: { duration: MOTION.reduced } } : "exit"
                      }
                    >
                      {workspaceEmpty ? (
                        <div className="mw-empty-workspace reading-column">
                          <EmptyMessage
                            kind="memory"
                            title="No page open"
                            detail="Choose a page from Files."
                          />
                        </div>
                      ) : (
                        <MemoryNote
                          summary={selectedMeta}
                          detail={visibleDetail}
                          listLoading={loading}
                          contentLoading={contentLoading}
                          contentNotice={contentNotice}
                          contentError={contentError}
                          wikiHandlers={wikiHandlers}
                          onFrontmatterChange={
                            visibleDetail?.editable && visibleDetail.editableContent != null
                              ? saveFrontmatter
                              : undefined
                          }
                          onRetry={() => {
                            if (selectedMeta) retryDetail(selectedMeta.path);
                          }}
                        />
                      )}
                    </motion.div>
                  </AnimatePresence>
                )}
              </main>
            </div>

            <div data-memory-zone="inspector">
              <PeekSurface
                open={inspectorOpen}
                onClose={() => setInspectorVisibility(false)}
                ariaLabel={inspectorPane === "links" ? "Page links" : "Page activity"}
                layer="memory-context"
                className="mw-context"
                flow="plane"
              >
                <div className="mw-context-plane">
                  <WorkspaceResizeHandle
                    target={layoutTarget}
                    cssVar="--mw-ctx-w"
                    store={CTX_WIDTH}
                    min={240}
                    max={480}
                    edge="start"
                    label="Resize context panel"
                    className="max-[900px]:hidden"
                  />
                  {inspectorDetail ? (
                    <MemoryInspector
                      page={inspectorDetail}
                      links={currentPageLinks}
                      history={currentPageHistory}
                      linksLoading={linksLoading || !inspectorDetailIsCurrent}
                      historyLoading={historyLoading || !inspectorDetailIsCurrent}
                      linkError={inspectorDetailIsCurrent ? linkError : null}
                      historyError={inspectorDetailIsCurrent ? historyError : null}
                      navigationDisabled={reviewPending || !inspectorDetailIsCurrent}
                      titleForPath={titleForPath}
                      onNavigate={navigateTo}
                      onRetryLinks={retryLinks}
                      onOpenDiff={(event, trigger) => {
                        void openDiff(event, trigger);
                      }}
                      activePane={inspectorPane}
                      onClose={() => setInspectorVisibility(false)}
                    />
                  ) : (
                    <Skeleton height="2rem" />
                  )}
                </div>
              </PeekSurface>
            </div>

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
            currentPageVersion={
              visibleDetail?.path === diffEvent.path ? visibleDetail.revision : null
            }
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
              setDiffEvent(null);
              setDiffClosing(false);
              clearRestoreError();
            }}
          />
        )}

        {editReview && reviewPresentation && (
          <MemoryEditReview
            kind={editReview.kind}
            reviewId={
              editReview.kind === "preview"
                ? editReview.preview.id
                : `conflict:${editReview.conflict.currentRevision}`
            }
            path={reviewPresentation.path}
            baseContent={reviewPresentation.baseContent}
            draftContent={reviewPresentation.draftContent}
            conflict={editReview.kind === "conflict" ? editReview.conflict : undefined}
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
      <WikiRenameDialogs
        approval={activeRenameApproval}
        draft={renameDraft}
        pending={renamePending}
        reconciliationRequired={renameReconciliationRequired}
        error={renameError}
        onAccept={(approvalId) => void resolveRename(approvalId, "accept")}
        onReject={(approvalId) => void resolveRename(approvalId, "reject")}
        onCancel={cancelRenameDraft}
        onRequest={(input) => void requestRename(input)}
        onReconcile={() => void reconcileRename()}
      />
    </>
  );
}
