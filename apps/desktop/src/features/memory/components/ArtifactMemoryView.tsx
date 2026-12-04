import clsx from "clsx";
import { useCallback, useMemo, useRef, useState } from "react";
import type { WikiRenamePlan } from "@/api/wiki";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { ViewFill } from "@/components/layout/ViewFill";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { InlineError } from "@/components/ui/InlineError";
import { SidebarPlacePortal } from "@/components/workspace/SidebarPlaceSlot";
import { MemoryDiffOverlay } from "@/features/memory/components/MemoryDiffOverlay";
import { MemoryDocumentTabs } from "@/features/memory/components/MemoryDocumentTabs";
import { MemoryEditReview } from "@/features/memory/components/MemoryEditReview";
import { MemoryInspectorPlane } from "@/features/memory/components/MemoryInspectorPlane";
import { MemoryInstruments } from "@/features/memory/components/MemoryInstruments";
import { MemoryMain } from "@/features/memory/components/MemoryMain";
import { MemoryQuickSwitcher } from "@/features/memory/components/MemoryQuickSwitcher";
import { NotebookRail } from "@/features/memory/components/NotebookRail";
import { WikiRenameDialog } from "@/features/memory/components/WikiRenameDialog";
import { useInstrumentsFit } from "@/features/memory/hooks/useInstrumentsFit";
import { useMemoryDocument } from "@/features/memory/hooks/useMemoryDocument";
import { useMemoryEditing, useWikiRename } from "@/features/memory/hooks/useMemoryEditing";
import { useMemoryInspector } from "@/features/memory/hooks/useMemoryInspector";
import { useMemoryNavigation } from "@/features/memory/hooks/useMemoryNavigation";
import {
  useMemorySummaries,
  useMemoryVaultReconciliation
} from "@/features/memory/hooks/useMemorySummaries";
import { useMemoryTabsAndMenus } from "@/features/memory/hooks/useMemoryTabs";
import {
  buildWorkspaceTree,
  displayTitle,
  isNotebookResourcePath,
  loadRailMode,
  memoryWikiHandlers,
  persistRailMode,
  withoutTitleDate,
  type MemoryArtifactDetail,
  type MemoryRailMode,
  type PageEditEvent
} from "@/features/memory/lib/memoryModel";
import { useRefReader } from "@/hooks/useRefReader";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useTimeout } from "@/lib/react/useTimeout";
import { useShortcut } from "@/lib/shell/shortcutLayer";

export function ArtifactMemoryView(): React.JSX.Element {
  const summaries = useMemorySummaries();
  const [activeDetail, setActiveDetail] = useState<MemoryArtifactDetail | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [railMode, setRailMode] = useState<MemoryRailMode>(loadRailMode);
  const [tabs, setTabs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState(0);
  const [workspaceEmpty, setWorkspaceEmpty] = useState(false);
  const [diffEvent, setDiffEvent] = useState<PageEditEvent | null>(null);
  const [diffClosing, setDiffClosing] = useState(false);

  const layoutRef = useRef<HTMLDivElement>(null);
  const layoutTarget = useRefReader(layoutRef);
  const mutationPendingRef = useRef(false);
  const mutationPending = useRefReader(mutationPendingRef);
  const diffReturnFocus = useRef<HTMLElement | null>(null);

  useTimeout(
    () => {
      const target = diffReturnFocus.current;
      diffReturnFocus.current = null;
      if (target?.isConnected && !target.closest("[inert]")) target.focus({ preventScroll: true });
    },
    diffEvent ? null : 0
  );

  const { collapsed: instrumentsCollapsed, toggle: toggleInstruments } = useInstrumentsFit(
    layoutRef,
    !workspaceEmpty && tabs.length > 0
  );

  useAsyncWork(() => summaries.load(), [summaries.load]);

  const navigable = useMemo(
    () => summaries.artifacts.filter((a) => isNotebookResourcePath(a.path)),
    [summaries.artifacts]
  );
  const titles = useMemo(
    () => new Map(summaries.artifacts.map((a) => [a.path, displayTitle(a)])),
    [summaries.artifacts]
  );
  const titleForPath = useCallback((path: string) => titles.get(path), [titles]);
  const tabTitleForPath = useCallback(
    (path: string) => {
      const t = titles.get(path);
      return t === undefined ? undefined : withoutTitleDate(t);
    },
    [titles]
  );
  const workspaceTree = useMemo(
    () => buildWorkspaceTree(navigable, summaries.directories),
    [navigable, summaries.directories]
  );
  const openWorkspace = useCallback(() => setWorkspaceEmpty(false), []);

  const nav = useMemoryNavigation({
    artifacts: navigable,
    activeDetail,
    loading: summaries.loading,
    activeTab,
    tabs,
    workspaceEmpty,
    layoutRef,
    mutationPendingRef,
    onWorkspaceOpened: openWorkspace
  });
  const selectedPath = nav.selectedArtifact?.path ?? null;

  const doc = useMemoryDocument({
    selectedArtifact: nav.selectedArtifact,
    navigationVersion: nav.navigationVersion,
    activeDetail,
    setActiveDetail,
    setTabs,
    setDiffClosing,
    mutationPendingRef,
    diffEvent,
    clearSelection: nav.clearSelection,
    isSelected: nav.isSelected,
    summaries
  });

  const edit = useMemoryEditing({
    detail: doc.visibleDetail ?? activeDetail,
    visibleDetail: doc.visibleDetail,
    selectedPath,
    layoutRef,
    mutationPendingRef,
    onSaved: doc.handleSaved,
    onRebased: doc.handleRebased
  });
  const { reviewClosing, finishReviewExit } = edit;

  const inspector = useMemoryInspector({
    selectedPath,
    selectedRevision: nav.selectedArtifact?.revision ?? null,
    artifacts: summaries.artifacts,
    activeDetail,
    visibleDetail: doc.visibleDetail,
    contentRefreshKey: doc.contentRefreshKey
  });

  const { load: loadSummaries } = summaries;
  const { navigateTo } = nav;
  const onRenamed = useCallback(
    (plan: WikiRenamePlan) => {
      void loadSummaries(() => navigateTo(plan.newPath, null));
    },
    [loadSummaries, navigateTo]
  );
  const rename = useWikiRename(onRenamed);

  useShortcut("openMemoryPage", (event) => {
    if (edit.editing != null || edit.reviewPending) return false;
    event.preventDefault();
    setSwitcherOpen(true);
    return true;
  });

  useMemoryVaultReconciliation(selectedPath, doc.refresh, summaries.load);

  const wikiHandlers = useMemo(
    () => memoryWikiHandlers(inspector.links, navigable, nav.navigateTo),
    [inspector.links, nav.navigateTo, navigable]
  );

  const menus = useMemoryTabsAndMenus({
    tabs,
    setTabs,
    activeTab,
    setActiveTab,
    setWorkspaceEmpty,
    currentPath: nav.selectedArtifact?.path ?? nav.selectedPath,
    artifacts: summaries.artifacts,
    visibleDetail: doc.visibleDetail,
    editing: edit.editing,
    reviewPending: edit.reviewPending,
    pageMutationPending: doc.pageMutationPending,
    mutationPending,
    navigateTo: nav.navigateTo,
    clearSelection: nav.clearSelection,
    hideInspector: () => inspector.setVisible(false),
    beginEditing: edit.beginEditing,
    openRename: rename.open,
    archiveDocument: doc.archive
  });

  const selectRailMode = (mode: MemoryRailMode) => {
    if (mutationPendingRef.current) return;
    setRailMode(mode);
    persistRailMode(mode);
  };

  return (
    <>
      <div
        ref={layoutRef}
        data-memory-layout="notebook"
        className={clsx(
          "memory-ws",
          instrumentsCollapsed && "instruments-collapsed",
          edit.editing && !edit.review && "note-editing"
        )}
      >
        <div className="memory-focus-cache">
          <div className="memory-focus-plane" inert={edit.review || diffEvent ? true : undefined}>
            <SidebarPlacePortal>
              <div data-memory-zone="rail" className="memory-place-host">
                <NotebookRail
                  mode={railMode}
                  tree={workspaceTree}
                  allNotes={navigable}
                  selectedPath={selectedPath}
                  loading={summaries.loading}
                  error={summaries.error}
                  rebuilding={summaries.rebuilding}
                  navigationDisabled={edit.reviewPending}
                  onModeChange={selectRailMode}
                  onSelect={nav.selectFile}
                  onRetry={() => void summaries.load()}
                  onRebuild={() => {
                    doc.clearNotice();
                    summaries.rebuild();
                  }}
                  pageMenu={(artifact, open) => menus.pageMenuEntries(artifact, { open })}
                />
              </div>
            </SidebarPlacePortal>

            <ViewFill place="column" memoryZone="workspace">
              {doc.archiveError && (
                <NoticeSlot kind="memory-review">
                  <InlineError>{doc.archiveError}</InlineError>
                </NoticeSlot>
              )}
              {tabs.length > 0 && (
                <MemoryDocumentTabs
                  paths={tabs}
                  titleForPath={tabTitleForPath}
                  activeIndex={activeTab}
                  disabled={edit.reviewPending}
                  onSelect={menus.switchTab}
                  onClose={menus.closeTab}
                  onOpenContextMenu={menus.openTabContextMenu}
                />
              )}

              <ContextMenu
                state={menus.tabContextMenu}
                onClose={() => menus.setTabContextMenu(null)}
                entries={menus.tabContextEntries}
              />
              <ContextMenu
                state={menus.pageContextMenu}
                onClose={() => menus.setPageContextMenu(null)}
                entries={menus.pageContextEntries}
                ariaLabel="Page actions"
              />

              {!workspaceEmpty && (
                <MemoryInstruments
                  collapsed={instrumentsCollapsed}
                  onToggleCollapsed={toggleInstruments}
                  inspectorOpen={inspector.open}
                  inspectorPane={inspector.pane}
                  setInspectorVisibility={inspector.setVisible}
                  openInspectorPane={inspector.openPane}
                  outgoingLinks={inspector.links?.totalOutgoing ?? 0}
                  reviewPending={edit.reviewPending}
                  editing={Boolean(edit.editing)}
                  reviewing={Boolean(edit.review)}
                  detail={doc.visibleDetail}
                  pageMutationPending={doc.pageMutationPending}
                  beginEditing={edit.beginEditing}
                  closeEditor={edit.closeEditor}
                  openPageMenu={menus.setPageContextMenu}
                />
              )}

              <MemoryMain
                labelledBy={tabs.length > 0 ? `memory-note-tab-${activeTab}` : undefined}
                pageKey={selectedPath ?? "empty"}
                workspaceEmpty={workspaceEmpty}
                editor={
                  edit.editing
                    ? {
                        path: edit.editing.path,
                        title: titleForPath(edit.editing.path) ?? edit.editing.path,
                        baseContent: edit.editing.baseContent,
                        value: edit.editing.draftContent,
                        saving: edit.editPending,
                        error: edit.error,
                        onClose: edit.closeEditor,
                        onChange: edit.changeDraft
                      }
                    : null
                }
                note={{
                  summary: nav.selectedArtifact,
                  detail: doc.visibleDetail,
                  listLoading: summaries.loading,
                  contentLoading: doc.contentLoading,
                  contentNotice: doc.contentNotice,
                  contentError: doc.contentError,
                  wikiHandlers,
                  onFrontmatterChange:
                    doc.visibleDetail?.editable && doc.visibleDetail.editableContent != null
                      ? edit.saveFrontmatter
                      : undefined,
                  onRetry: () => {
                    if (nav.selectedArtifact) doc.refresh();
                  }
                }}
              />
            </ViewFill>

            <MemoryInspectorPlane
              open={inspector.open}
              pane={inspector.pane}
              layoutTarget={layoutTarget}
              onClose={() => inspector.setVisible(false)}
              inspector={
                inspector.detail
                  ? {
                      page: inspector.detail,
                      links: inspector.links,
                      history: inspector.history,
                      linksLoading: inspector.linksLoading || !inspector.detailIsCurrent,
                      historyLoading: inspector.historyLoading || !inspector.detailIsCurrent,
                      linkError: inspector.detailIsCurrent ? inspector.linkError : null,
                      historyError: inspector.detailIsCurrent ? inspector.historyError : null,
                      navigationDisabled: edit.reviewPending || !inspector.detailIsCurrent,
                      titleForPath,
                      onNavigate: nav.navigateTo,
                      onRetryLinks: inspector.retryLinks,
                      onOpenDiff: (event, trigger) => {
                        if (mutationPendingRef.current) return;
                        if (!diffEvent) diffReturnFocus.current = trigger;
                        setDiffClosing(false);
                        doc.clearRestoreError();
                        setDiffEvent(event);
                      }
                    }
                  : null
              }
            />

            <MemoryQuickSwitcher
              open={switcherOpen}
              artifacts={navigable}
              recentPaths={nav.recentPaths}
              onClose={() => setSwitcherOpen(false)}
              onSelect={(path) => {
                setSwitcherOpen(false);
                nav.navigateTo(path, null);
              }}
            />
          </div>
        </div>

        {diffEvent && (
          <MemoryDiffOverlay
            event={diffEvent}
            path={diffEvent.path}
            open={!diffClosing}
            restorePending={doc.restorePending}
            restoreError={doc.restoreError}
            onRestore={
              doc.visibleDetail?.path === diffEvent.path && doc.visibleDetail.repositoryHead != null
                ? () =>
                    void doc.restore({
                      begin: inspector.beginExternalRefresh,
                      accept: inspector.acceptExternalRefresh
                    })
                : undefined
            }
            onOpenChange={(open) => setDiffClosing(!open)}
            onExitComplete={() => {
              setDiffEvent(null);
              setDiffClosing(false);
              doc.clearRestoreError();
            }}
          />
        )}

        {edit.review && edit.reviewPresentation && (
          <MemoryEditReview
            kind={edit.review.kind}
            reviewId={
              edit.review.kind === "preview"
                ? edit.review.preview.id
                : `conflict:${edit.review.conflict.currentRevision}`
            }
            path={edit.reviewPresentation.path}
            baseContent={edit.reviewPresentation.baseContent}
            draftContent={edit.reviewPresentation.draftContent}
            conflict={edit.review.kind === "conflict" ? edit.review.conflict : undefined}
            pending={edit.reviewPending}
            error={edit.error}
            closing={reviewClosing}
            onExitComplete={finishReviewExit}
            onApply={() => void edit.applyReview()}
            onCancel={edit.returnFromReview}
            onRebase={edit.rebaseConflict}
          />
        )}
      </div>
      <WikiRenameDialog rename={rename} />
    </>
  );
}
