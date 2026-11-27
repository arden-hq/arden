import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { memoryPageMenuEntries } from "@/actions/memoryMenu";
import { resolveMemoryPath } from "@/api/memoryPath";
import { keptWikiPage } from "@/api/wiki";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import type { MemoryPageContextMenuState } from "@/features/memory/components/MemoryInstruments";
import type {
  MemoryArtifactDetail,
  MemoryArtifactSummary
} from "@/features/memory/lib/memoryModel";
import type { MenuEntry } from "@/lib/menu/model";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { shortcutLabel } from "@/lib/shell/shortcuts";

type TabCloseAction = "close-tab" | "close-others" | "close-right" | "close-all";
type MenuPage = Pick<MemoryArtifactSummary, "path" | "title" | "editable" | "pageId"> & {
  revision: string | null;
};

function planTabClose(
  tabs: readonly string[],
  activeTab: number,
  targetIndex: number,
  action: TabCloseAction
) {
  const target = tabs[targetIndex];
  if (target === undefined)
    return { changed: false, tabs: [...tabs], activeTab, empty: !tabs.length };
  if (action === "close-all")
    return { changed: tabs.length > 0, tabs: [], activeTab: 0, empty: true };
  if (action === "close-others")
    return tabs.length === 1
      ? { changed: false, tabs: [...tabs], activeTab, empty: false }
      : { changed: true, tabs: [target], activeTab: 0, empty: false };
  if (action === "close-right")
    return targetIndex >= tabs.length - 1
      ? { changed: false, tabs: [...tabs], activeTab, empty: false }
      : {
          changed: true,
          tabs: tabs.slice(0, targetIndex + 1),
          activeTab: targetIndex,
          empty: false
        };
  const next = tabs.filter((_, i) => i !== targetIndex);
  if (next.length === 0) return { changed: true, tabs: [], activeTab: 0, empty: true };
  let nextActive = activeTab;
  if (nextActive >= next.length) nextActive = next.length - 1;
  else if (targetIndex < nextActive) nextActive -= 1;
  return { changed: true, tabs: next, activeTab: nextActive, empty: false };
}

export function useMemoryTabsAndMenus({
  tabs,
  setTabs,
  activeTab,
  setActiveTab,
  setWorkspaceEmpty,
  currentPath,
  artifacts,
  visibleDetail,
  editing,
  reviewPending,
  pageMutationPending,
  mutationPending,
  navigateTo,
  clearSelection,
  hideInspector,
  beginEditing,
  openRename,
  archiveDocument
}: {
  tabs: string[];
  setTabs: Dispatch<SetStateAction<string[]>>;
  activeTab: number;
  setActiveTab: Dispatch<SetStateAction<number>>;
  setWorkspaceEmpty: Dispatch<SetStateAction<boolean>>;
  currentPath: string | null | undefined;
  artifacts: readonly MemoryArtifactSummary[];
  visibleDetail: MemoryArtifactDetail | null;
  editing: unknown;
  reviewPending: boolean;
  pageMutationPending: boolean;
  mutationPending: () => boolean | undefined;
  navigateTo: (path: string, anchor: string | null) => void;
  clearSelection: (path?: string) => void;
  hideInspector: () => void;
  beginEditing: () => void;
  openRename: (input: { pageId: string; path: string; title: string }) => void;
  archiveDocument: (input: { path: string; title: string; revision: string }) => Promise<unknown>;
}): {
  switchTab: (index: number) => void;
  closeTab: (index: number) => void;
  tabContextMenu: (ContextMenuPosition & { index: number; path: string }) | null;
  setTabContextMenu: Dispatch<
    SetStateAction<(ContextMenuPosition & { index: number; path: string }) | null>
  >;
  pageContextMenu: MemoryPageContextMenuState | null;
  setPageContextMenu: Dispatch<SetStateAction<MemoryPageContextMenuState | null>>;
  pageMenuEntries: (
    page: MenuPage,
    options?: { open?: () => void; local?: MenuEntry[] }
  ) => MenuEntry[];
  pageContextEntries: MenuEntry[];
  tabContextEntries: MenuEntry[];
  openTabContextMenu: (
    index: number,
    path: string,
    trigger: HTMLElement,
    source: ContextMenuPosition["source"],
    x: number,
    y: number
  ) => void;
} {
  const [tabContextMenu, setTabContextMenu] = useState<
    (ContextMenuPosition & { index: number; path: string }) | null
  >(null);
  const [pageContextMenu, setPageContextMenu] = useState<MemoryPageContextMenuState | null>(null);

  useAfterLayout(() => {
    if (!currentPath) return;
    const existing = tabs.indexOf(currentPath);
    if (existing >= 0) {
      if (existing !== activeTab) setActiveTab(existing);
    } else {
      setTabs([...tabs, currentPath]);
      setActiveTab(tabs.length);
    }
  }, [activeTab, currentPath, setActiveTab, setTabs, tabs]);

  const switchTab = useCallback(
    (index: number) => {
      if (index === activeTab || mutationPending()) return;
      const target = tabs[index];
      if (!target) return;
      setActiveTab(index);
      navigateTo(target, null);
    },
    [activeTab, mutationPending, navigateTo, setActiveTab, tabs]
  );

  const closeTabs = useCallback(
    (targetIndex: number, action: TabCloseAction) => {
      if (mutationPending()) return;
      const plan = planTabClose(tabs, activeTab, targetIndex, action);
      if (!plan.changed) return;
      const nextPath = plan.tabs[plan.activeTab];
      if (plan.empty || nextPath === undefined) {
        setTabs([]);
        setActiveTab(0);
        setWorkspaceEmpty(true);
        clearSelection();
        hideInspector();
        return;
      }
      setTabs(plan.tabs);
      setActiveTab(plan.activeTab);
      if (nextPath !== currentPath) navigateTo(nextPath, null);
    },
    [
      activeTab,
      clearSelection,
      currentPath,
      hideInspector,
      mutationPending,
      navigateTo,
      setActiveTab,
      setTabs,
      setWorkspaceEmpty,
      tabs
    ]
  );

  const pageMenuEntries = useCallback(
    (
      page: MenuPage,
      { open, local }: { open?: () => void; local?: MenuEntry[] } = {}
    ): MenuEntry[] => {
      const onScreen = visibleDetail?.path === page.path ? visibleDetail : null;
      const kept = keptWikiPage(page.path) !== undefined;
      const { pageId, revision } = page;
      return memoryPageMenuEntries({
        path: page.path,
        writable: page.editable && !pageMutationPending && !reviewPending,
        verbs: {
          open,
          edit: onScreen?.editableContent != null && !editing ? beginEditing : undefined,
          rename:
            pageId && !kept
              ? () => openRename({ pageId, path: page.path, title: page.title })
              : undefined,
          archive:
            revision != null && !kept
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
      openRename,
      pageMutationPending,
      reviewPending,
      visibleDetail
    ]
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

  return {
    switchTab,
    closeTab: (index: number) => closeTabs(index, "close-tab"),
    tabContextMenu,
    setTabContextMenu,
    pageContextMenu,
    setPageContextMenu,
    pageMenuEntries,
    pageContextEntries: pageContextMenu ? pageMenuEntries(pageContextMenu.page) : [],
    tabContextEntries,
    openTabContextMenu: (
      index: number,
      path: string,
      trigger: HTMLElement,
      source: ContextMenuPosition["source"],
      x: number,
      y: number
    ) => {
      if (!mutationPending()) setTabContextMenu({ index, path, trigger, source, x, y });
    }
  };
}
