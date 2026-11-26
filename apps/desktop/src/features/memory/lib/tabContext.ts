const MEMORY_TAB_CLOSE_ACTION = {
  closeTab: "close-tab",
  closeOthers: "close-others",
  closeRight: "close-right",
  closeAll: "close-all"
} as const;
export type MemoryTabCloseAction =
  (typeof MEMORY_TAB_CLOSE_ACTION)[keyof typeof MEMORY_TAB_CLOSE_ACTION];

export interface MemoryTabClosePlan {
  changed: boolean;
  tabs: string[];
  activeTab: number;
  empty: boolean;
}

export interface MemoryTabOpenPlan {
  changed: boolean;
  tabs: string[];
  activeTab: number;
}

export function planMemoryTabOpen(
  tabs: readonly string[],
  activeTab: number,
  path: string
): MemoryTabOpenPlan {
  const existing = tabs.indexOf(path);
  if (existing >= 0) {
    return {
      changed: existing !== activeTab,
      tabs: [...tabs],
      activeTab: existing
    };
  }
  return {
    changed: true,
    tabs: [...tabs, path],
    activeTab: tabs.length
  };
}

export function planMemoryTabClose(
  tabs: readonly string[],
  activeTab: number,
  targetIndex: number,
  action: MemoryTabCloseAction
): MemoryTabClosePlan {
  const target = tabs[targetIndex];
  if (target === undefined) {
    return { changed: false, tabs: [...tabs], activeTab, empty: tabs.length === 0 };
  }

  if (action === MEMORY_TAB_CLOSE_ACTION.closeAll) {
    return { changed: tabs.length > 0, tabs: [], activeTab: 0, empty: true };
  }

  if (action === MEMORY_TAB_CLOSE_ACTION.closeOthers) {
    if (tabs.length === 1) return { changed: false, tabs: [...tabs], activeTab, empty: false };
    return { changed: true, tabs: [target], activeTab: 0, empty: false };
  }

  if (action === MEMORY_TAB_CLOSE_ACTION.closeRight) {
    if (targetIndex >= tabs.length - 1)
      return { changed: false, tabs: [...tabs], activeTab, empty: false };
    return {
      changed: true,
      tabs: tabs.slice(0, targetIndex + 1),
      activeTab: targetIndex,
      empty: false
    };
  }

  const next = tabs.filter((_, index) => index !== targetIndex);
  if (next.length === 0) return { changed: true, tabs: [], activeTab: 0, empty: true };
  let nextActive = activeTab;
  if (nextActive >= next.length) nextActive = next.length - 1;
  else if (targetIndex < nextActive) nextActive -= 1;
  return { changed: true, tabs: next, activeTab: nextActive, empty: false };
}
