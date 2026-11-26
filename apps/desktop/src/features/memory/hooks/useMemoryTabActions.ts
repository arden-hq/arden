import { useCallback, type Dispatch, type SetStateAction } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import {
  planMemoryTabClose,
  planMemoryTabOpen,
  type MemoryTabCloseAction
} from "@/features/memory/lib/tabContext";

export function useMemoryTabActions({
  tabs,
  setTabs,
  activeTab,
  setActiveTab,
  setWorkspaceEmpty,
  currentPath,
  mutationPending,
  navigateTo,
  clearSelection,
  hideInspector
}: {
  tabs: string[];
  setTabs: Dispatch<SetStateAction<string[]>>;
  activeTab: number;
  setActiveTab: Dispatch<SetStateAction<number>>;
  setWorkspaceEmpty: Dispatch<SetStateAction<boolean>>;
  currentPath: string | null | undefined;
  mutationPending: () => boolean | undefined;
  navigateTo: (path: string, anchor: string | null) => void;
  clearSelection: (path?: string) => void;
  hideInspector: () => void;
}): {
  switchTab: (index: number) => void;
  closeTabs: (index: number, action: MemoryTabCloseAction) => void;
  closeTab: (index: number) => void;
} {
  useAfterLayout(() => {
    if (!currentPath) return;
    const plan = planMemoryTabOpen(tabs, activeTab, currentPath);
    if (!plan.changed) return;
    if (plan.tabs.length !== tabs.length) setTabs(plan.tabs);
    if (plan.activeTab !== activeTab) setActiveTab(plan.activeTab);
  }, [activeTab, currentPath, tabs]);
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
  const closeTab = useCallback(
    (index: number) => {
      closeTabs(index, "close-tab");
    },
    [closeTabs]
  );
  return { switchTab, closeTabs, closeTab };
}
