import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { slugify } from "@arden-hq/std/slug";
import { resolveMemoryPath } from "@/api/memoryPath";
import {
  README_FILE,
  type MemoryArtifactDetail,
  type MemoryArtifactSummary
} from "@/features/memory/lib/memoryModel";
import { decodeJsonText } from "@/lib/data/jsonText";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { NavigationHistory as GenericHistory } from "@/lib/navigation/navigationHistory";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { useStore } from "@/stores";
import { panelOf } from "@/stores/workspace";

const LAST_PATH_KEY = "arden.desktop.memory.lastPath";

interface NavigationLocation {
  path: string;
  anchor: string | null;
  scrollTop: number;
  focusSelector: string | null;
}

function findNoteScroller(root: HTMLElement | null, path: string): HTMLElement | null {
  const article = Array.from(
    root?.querySelectorAll<HTMLElement>("[data-memory-note-path]") ?? []
  ).find((el) => el.dataset.memoryNotePath === path);
  return article?.querySelector<HTMLElement>("[data-memory-note-scroll]") ?? null;
}

function matchingTargets(scroller: HTMLElement, kind: "wikilink" | "inline", target: string) {
  const attr = kind === "wikilink" ? "data-wikilink" : "data-memory-path";
  return Array.from(scroller.querySelectorAll<HTMLElement>(`[${attr}]`)).filter(
    (el) => (kind === "wikilink" ? el.dataset.wikilink : el.dataset.memoryPath) === target
  );
}

function focusToken(element: HTMLElement, scroller: HTMLElement): string | null {
  let kind: "wikilink" | "inline" | null = null;
  if (element.dataset.wikilink != null) kind = "wikilink";
  else if (element.dataset.memoryPath != null) kind = "inline";
  const target = kind === "wikilink" ? element.dataset.wikilink : element.dataset.memoryPath;
  if (!kind || target == null) return null;
  const occurrence = matchingTargets(scroller, kind, target).indexOf(element);
  return occurrence < 0 ? null : JSON.stringify({ kind, target, occurrence });
}

function restoreFocusToken(value: string, scroller: HTMLElement) {
  try {
    const decoded = decodeJsonText(value) as Partial<{
      kind: "wikilink" | "inline";
      target: string;
      occurrence: number;
    }> | null;
    if (
      !decoded ||
      (decoded.kind !== "wikilink" && decoded.kind !== "inline") ||
      typeof decoded.target !== "string" ||
      !Number.isInteger(decoded.occurrence) ||
      (decoded.occurrence ?? -1) < 0
    )
      return;
    matchingTargets(scroller, decoded.kind, decoded.target)[decoded.occurrence ?? 0]?.focus({
      preventScroll: true
    });
  } catch {
    return;
  }
}

export function useMemoryNavigation({
  artifacts,
  activeDetail,
  loading,
  activeTab,
  tabs,
  workspaceEmpty,
  layoutRef,
  mutationPendingRef,
  onWorkspaceOpened
}: {
  artifacts: MemoryArtifactSummary[];
  activeDetail: MemoryArtifactDetail | null;
  loading: boolean;
  activeTab: number;
  tabs: string[];
  workspaceEmpty: boolean;
  layoutRef: RefObject<HTMLDivElement | null>;
  mutationPendingRef: RefObject<boolean>;
  onWorkspaceOpened: () => void;
}): {
  selectedPath: string | null;
  selectedArtifact: MemoryArtifactSummary | null;
  navigationVersion: number;
  recentPaths: string[];
  navigateTo: (requestedPath: string, anchor?: string | null) => void;
  selectFile: (path: string) => void;
  clearSelection: (path?: string) => void;
  isSelected: (path: string) => boolean;
} {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [historyLocations, setHistoryLocations] = useState<readonly NavigationLocation[]>([]);
  const [navigationVersion, setNavigationVersion] = useState(0);
  const memoryTarget = useStore((s) => panelOf(s.workspace, "memory")?.target ?? null);
  const clearPanelTarget = useStore((s) => s.clearPanelTarget);
  const setPanelCurrent = useStore((s) => s.setPanelCurrent);
  const history = useRef(
    new GenericHistory<NavigationLocation>(
      (a, b) => a.path === b.path && a.anchor === b.anchor,
      100
    )
  );
  const pendingRestore = useRef<NavigationLocation | null>(null);
  const restoreByPath = useRef(new Map<string, NavigationLocation>());

  const selectedArtifact =
    selectedPath === null ? null : (resolveMemoryPath(artifacts, selectedPath) ?? null);
  const currentPath = selectedArtifact?.path ?? selectedPath;
  const currentPathRef = useLatest(currentPath);

  useMirror(selectedPath, (path) => {
    if (path) writeStoredText(LAST_PATH_KEY, path);
  });

  useAfterLayout(() => {
    if (loading || mutationPendingRef.current) return;
    if (workspaceEmpty && tabs.length === 0) {
      if (selectedPath !== null) setSelectedPath(null);
      return;
    }
    const selected = selectedPath === null ? undefined : resolveMemoryPath(artifacts, selectedPath);
    if (selected) {
      if (selected.path !== selectedPath) setSelectedPath(selected.path);
      return;
    }
    const resolve = (p: string | undefined) =>
      p == null ? null : (resolveMemoryPath(artifacts, p)?.path ?? null);
    const fallback =
      resolve(tabs[activeTab]) ??
      resolve(readStoredText(LAST_PATH_KEY)) ??
      (artifacts.some((a) => a.path === README_FILE) ? README_FILE : null) ??
      artifacts[0]?.path ??
      null;
    if (fallback) {
      history.current.push({ path: fallback, anchor: null, scrollTop: 0, focusSelector: null });
      setHistoryLocations(history.current.locations());
    }
    setSelectedPath(fallback);
  }, [activeTab, artifacts, loading, mutationPendingRef, selectedPath, tabs, workspaceEmpty]);

  const navigateTo = useCallback(
    (requestedPath: string, anchor: string | null = null) => {
      if (mutationPendingRef.current) return;
      const path = resolveMemoryPath(artifacts, requestedPath)?.path ?? requestedPath;
      if (workspaceEmpty) onWorkspaceOpened();
      const destination = history.current.current;
      if (
        destination?.path === path &&
        destination.anchor === anchor &&
        currentPathRef.current === path
      ) {
        if (anchor) {
          pendingRestore.current = destination;
          setHistoryLocations(history.current.locations());
        }
        return;
      }
      const prevPath = currentPathRef.current;
      if (prevPath) {
        const scroller = findNoteScroller(layoutRef.current, prevPath);
        const active = document.activeElement;
        const current: NavigationLocation = {
          path: prevPath,
          anchor: destination?.path === prevPath ? destination.anchor : null,
          scrollTop: scroller?.scrollTop ?? 0,
          focusSelector:
            active instanceof HTMLElement && scroller?.contains(active)
              ? focusToken(active, scroller)
              : null
        };
        history.current.replaceCurrent(current);
        restoreByPath.current.set(current.path, current);
      }
      const remembered = anchor ? null : restoreByPath.current.get(path);
      const next: NavigationLocation = {
        path,
        anchor,
        scrollTop: remembered?.scrollTop ?? 0,
        focusSelector: remembered?.focusSelector ?? null
      };
      history.current.push(next);
      pendingRestore.current = next;
      setHistoryLocations(history.current.locations());
      setNavigationVersion((v) => v + 1);
      setSelectedPath(path);
    },
    [artifacts, currentPathRef, layoutRef, mutationPendingRef, onWorkspaceOpened, workspaceEmpty]
  );

  useAfterLayout(() => {
    if (loading || !memoryTarget) return;
    const target = resolveMemoryPath(artifacts, memoryTarget.path);
    if (!target) return;
    clearPanelTarget("memory");
    if (selectedPath !== target.path || memoryTarget.anchor)
      navigateTo(target.path, memoryTarget.anchor);
  }, [artifacts, clearPanelTarget, loading, memoryTarget, navigateTo, selectedPath]);

  useMirror(currentPath, (path) => setPanelCurrent("memory", path), {
    restartOn: [setPanelCurrent]
  });

  usePollLoop(
    () => {
      const detail = activeDetail;
      const location = pendingRestore.current;
      let attempts = 0;
      return () => {
        if (!detail || !location || location.path !== detail.path) return null;
        const scroller = findNoteScroller(layoutRef.current, location.path);
        if (!scroller) {
          attempts += 1;
          return attempts < 60 ? 16 : null;
        }
        pendingRestore.current = null;
        if (location.anchor) {
          const normalized = slugify(location.anchor);
          const heading = Array.from(
            scroller.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")
          ).find((el) => el.id === location.anchor || slugify(el.textContent ?? "") === normalized);
          if (heading) {
            heading.tabIndex = -1;
            heading.scrollIntoView({ block: "start" });
            heading.focus({ preventScroll: true });
            return null;
          }
        }
        scroller.scrollTop = location.scrollTop;
        if (location.focusSelector) restoreFocusToken(location.focusSelector, scroller);
        return null;
      };
    },
    { firstMs: 0, restartOn: [activeDetail, historyLocations, layoutRef] }
  );

  const recentPaths = useMemo(() => {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const loc of historyLocations) {
      if (loc.path === currentPath || seen.has(loc.path)) continue;
      seen.add(loc.path);
      paths.push(loc.path);
    }
    return paths;
  }, [currentPath, historyLocations]);

  const clearSelection = useCallback((path?: string) => {
    setSelectedPath((cur) => (path == null || cur === path ? null : cur));
  }, []);

  const isSelected = useCallback(
    (path: string) => currentPathRef.current === path,
    [currentPathRef]
  );
  const selectFile = useCallback((path: string) => navigateTo(path, null), [navigateTo]);

  return {
    selectedPath,
    selectedArtifact,
    navigationVersion,
    recentPaths,
    navigateTo,
    selectFile,
    clearSelection,
    isSelected
  };
}
