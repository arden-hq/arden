import { useCallback, useMemo, useState, type RefObject } from "react";
import { memoryPageMenuEntries } from "@/actions/memoryMenu";
import { resolveMemoryPath } from "@/api/memoryPath";
import { keptWikiPage } from "@/api/wiki";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import type { MenuEntry } from "@/lib/menu/model";
import { shortcutLabel } from "@/lib/shell/shortcuts";
import type { MemoryPageContextMenuState } from "@/features/memory/components/MemoryInstruments";
import type { MemoryTabCloseAction } from "@/features/memory/lib/tabContext";
import type {
  MemoryArtifactDetail,
  MemoryArtifactSummary
} from "@/features/memory/lib/notebookTypes";

interface MemoryTabContextMenuState extends ContextMenuPosition {
  index: number;
  path: string;
}

type MenuPage = Pick<MemoryArtifactSummary, "path" | "title" | "editable" | "pageId"> & {
  revision: string | null;
};

export function useMemoryContextMenus({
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
}: {
  artifacts: readonly MemoryArtifactSummary[];
  visibleDetail: MemoryArtifactDetail | null;
  editing: unknown;
  reviewPending: boolean;
  pageMutationPending: boolean;
  mutationPendingRef: RefObject<boolean>;
  beginEditing: () => void;
  openRename: (input: { pageId: string; path: string; title: string }) => void;
  archiveDocument: (input: { path: string; title: string; revision: string }) => Promise<unknown>;
  closeTabs: (index: number, action: MemoryTabCloseAction) => void;
  switchTab: (index: number) => void;
}): {
  tabContextMenu: MemoryTabContextMenuState | null;
  setTabContextMenu: (state: MemoryTabContextMenuState | null) => void;
  pageContextMenu: MemoryPageContextMenuState | null;
  setPageContextMenu: (state: MemoryPageContextMenuState | null) => void;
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
  const [tabContextMenu, setTabContextMenu] = useState<MemoryTabContextMenuState | null>(null);
  const [pageContextMenu, setPageContextMenu] = useState<MemoryPageContextMenuState | null>(null);
  const pageMenuEntries = useCallback(
    (page: MenuPage, { open, local }: { open?: () => void; local?: MenuEntry[] } = {}) => {
      const { pageId, revision } = page;
      const onScreen = visibleDetail?.path === page.path ? visibleDetail : null;
      const kept = keptWikiPage(page.path) !== undefined;
      return memoryPageMenuEntries({
        path: page.path,
        writable: page.editable && !pageMutationPending && !reviewPending,
        verbs: {
          open,
          edit: onScreen && onScreen.editableContent != null && !editing ? beginEditing : undefined,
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
  const pageContextEntries = useMemo<MenuEntry[]>(
    () => (pageContextMenu ? pageMenuEntries(pageContextMenu.page) : []),
    [pageContextMenu, pageMenuEntries]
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
    [mutationPendingRef]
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
    tabContextMenu,
    setTabContextMenu,
    pageContextMenu,
    setPageContextMenu,
    pageMenuEntries,
    pageContextEntries,
    tabContextEntries,
    openTabContextMenu
  };
}
