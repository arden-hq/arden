import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { decodeJsonText } from "@/lib/data/jsonText";
import { slugify } from "@arden-hq/std/slug";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { resolveMemoryPath } from "@/api/memoryPath";
import { useStore } from "@/stores";
import { panelOf } from "@/stores/workspace";
import {
  NavigationHistory,
  type NavigationLocation
} from "@/features/memory/lib/navigationHistory";
import type {
  MemoryArtifactDetail,
  MemoryArtifactSummary
} from "@/features/memory/lib/notebookTypes";
import { MEMORY_FILE } from "@/features/memory/lib/memoryPaths";

const LAST_PATH_KEY = "arden.desktop.memory.lastPath";

interface MemoryFocusToken {
  kind: MemoryFocusTokenKind;
  target: string;
  occurrence: number;
}

const MEMORY_FOCUS_TOKEN_KIND = { wikilink: "wikilink", inline: "inline" } as const;
type MemoryFocusTokenKind = (typeof MEMORY_FOCUS_TOKEN_KIND)[keyof typeof MEMORY_FOCUS_TOKEN_KIND];

function focusToken(element: HTMLElement, scroller: HTMLElement): string | null {
  const inlineKind = element.dataset.memoryPath != null ? MEMORY_FOCUS_TOKEN_KIND.inline : null;
  const kind: MemoryFocusTokenKind | null =
    element.dataset.wikilink != null ? MEMORY_FOCUS_TOKEN_KIND.wikilink : inlineKind;
  const target =
    kind === MEMORY_FOCUS_TOKEN_KIND.wikilink
      ? element.dataset.wikilink
      : element.dataset.memoryPath;
  if (!kind || target == null) return null;
  const attribute =
    kind === MEMORY_FOCUS_TOKEN_KIND.wikilink ? "data-wikilink" : "data-memory-path";
  const matches = Array.from(scroller.querySelectorAll<HTMLElement>(`[${attribute}]`)).filter(
    (candidate) =>
      (kind === MEMORY_FOCUS_TOKEN_KIND.wikilink
        ? candidate.dataset.wikilink
        : candidate.dataset.memoryPath) === target
  );
  const occurrence = matches.indexOf(element);
  return occurrence < 0
    ? null
    : JSON.stringify({ kind, target, occurrence } satisfies MemoryFocusToken);
}

function restoreFocusToken(value: string, scroller: HTMLElement) {
  let decoded: unknown;
  try {
    decoded = decodeJsonText(value);
  } catch {
    return;
  }
  if (typeof decoded !== "object" || decoded === null) return;
  const token = decoded as MemoryFocusToken;
  if (
    (token.kind !== MEMORY_FOCUS_TOKEN_KIND.wikilink &&
      token.kind !== MEMORY_FOCUS_TOKEN_KIND.inline) ||
    typeof token.target !== "string" ||
    !Number.isInteger(token.occurrence) ||
    token.occurrence < 0
  )
    return;
  const attribute =
    token.kind === MEMORY_FOCUS_TOKEN_KIND.wikilink ? "data-wikilink" : "data-memory-path";
  const matches = Array.from(scroller.querySelectorAll<HTMLElement>(`[${attribute}]`)).filter(
    (candidate) =>
      (token.kind === MEMORY_FOCUS_TOKEN_KIND.wikilink
        ? candidate.dataset.wikilink
        : candidate.dataset.memoryPath) === token.target
  );
  matches[token.occurrence]?.focus({ preventScroll: true });
}

interface UseMemoryNavigationOptions {
  artifacts: MemoryArtifactSummary[];
  activeDetail: MemoryArtifactDetail | null;
  loading: boolean;
  activeTab: number;
  tabs: string[];
  workspaceEmpty: boolean;
  layoutRef: RefObject<HTMLDivElement | null>;
  mutationPendingRef: RefObject<boolean>;
  onWorkspaceOpened: () => void;
}

export type UseMemoryNavigationResult = {
  selectedPath: string | null;
  selectedArtifact: MemoryArtifactSummary | null;
  navigationVersion: number;
  recentPaths: string[];
  navigateTo: (requestedPath: string, anchor?: string | null) => void;
  selectFile: (path: string) => void;
  clearSelection: (path?: string) => void;
  isSelected: (path: string) => boolean;
};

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
}: UseMemoryNavigationOptions): UseMemoryNavigationResult {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [historyLocations, setHistoryLocations] = useState<readonly NavigationLocation[]>([]);
  const [navigationVersion, setNavigationVersion] = useState(0);
  const memoryTarget = useStore((state) => panelOf(state.workspace, "memory")?.target ?? null);
  const clearPanelTarget = useStore((state) => state.clearPanelTarget);
  const setPanelCurrent = useStore((state) => state.setPanelCurrent);
  const navigationHistory = useRef(new NavigationHistory());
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
    const stored = readStoredText(LAST_PATH_KEY);
    const restored =
      stored === undefined ? null : (resolveMemoryPath(artifacts, stored)?.path ?? null);
    const activeTabPath = tabs[activeTab];
    const tabFallback =
      activeTabPath == null ? null : (resolveMemoryPath(artifacts, activeTabPath)?.path ?? null);
    const fallback =
      tabFallback ??
      restored ??
      (artifacts.some((artifact) => artifact.path === MEMORY_FILE.readme)
        ? MEMORY_FILE.readme
        : null) ??
      artifacts[0]?.path ??
      null;
    if (fallback) {
      navigationHistory.current.push({
        path: fallback,
        anchor: null,
        scrollTop: 0,
        focusSelector: null
      });
      setHistoryLocations(navigationHistory.current.locations());
    }
    setSelectedPath(fallback);
  }, [activeTab, artifacts, loading, mutationPendingRef, selectedPath, tabs, workspaceEmpty]);

  const currentLocation = useCallback((): NavigationLocation | null => {
    const path = currentPathRef.current;
    if (!path) return null;
    const article = Array.from(
      layoutRef.current?.querySelectorAll<HTMLElement>("[data-memory-note-path]") ?? []
    ).find((candidate) => candidate.dataset.memoryNotePath === path);
    const scroller = article?.querySelector<HTMLElement>("[data-memory-note-scroll]");
    const active = document.activeElement;
    const focusSelector =
      active instanceof HTMLElement && scroller?.contains(active)
        ? focusToken(active, scroller)
        : null;
    const current = navigationHistory.current.current;
    return {
      path,
      anchor: current?.path === path ? current.anchor : null,
      scrollTop: scroller?.scrollTop ?? 0,
      focusSelector
    };
  }, [currentPathRef, layoutRef]);

  const navigateTo = useCallback(
    (requestedPath: string, anchor: string | null = null) => {
      if (mutationPendingRef.current) return;
      const path = resolveMemoryPath(artifacts, requestedPath)?.path ?? requestedPath;
      if (workspaceEmpty) onWorkspaceOpened();
      const destination = navigationHistory.current.current;
      if (
        destination?.path === path &&
        destination.anchor === anchor &&
        currentPathRef.current === path
      ) {
        if (anchor) {
          pendingRestore.current = destination;
          setHistoryLocations(navigationHistory.current.locations());
        }
        return;
      }
      const current = currentLocation();
      if (current) {
        navigationHistory.current.replaceCurrent(current);
        restoreByPath.current.set(current.path, current);
      }
      const remembered = anchor ? null : restoreByPath.current.get(path);
      const next = {
        path,
        anchor,
        scrollTop: remembered?.scrollTop ?? 0,
        focusSelector: remembered?.focusSelector ?? null
      };
      navigationHistory.current.push(next);
      pendingRestore.current = next;
      setHistoryLocations(navigationHistory.current.locations());
      setNavigationVersion((version) => version + 1);
      setSelectedPath(path);
    },
    [
      artifacts,
      currentLocation,
      currentPathRef,
      mutationPendingRef,
      onWorkspaceOpened,
      workspaceEmpty
    ]
  );

  useAfterLayout(() => {
    if (loading || !memoryTarget) return;
    const target = resolveMemoryPath(artifacts, memoryTarget.path);
    if (!target) return;
    clearPanelTarget("memory");
    if (selectedPath === target.path && !memoryTarget.anchor) return;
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
        const article = Array.from(
          layoutRef.current?.querySelectorAll<HTMLElement>("[data-memory-note-path]") ?? []
        ).find((candidate) => candidate.dataset.memoryNotePath === location.path);
        const scroller = article?.querySelector<HTMLElement>("[data-memory-note-scroll]");
        if (!scroller) {
          attempts += 1;
          return attempts < 60 ? 16 : null;
        }
        pendingRestore.current = null;
        if (location.anchor) {
          const normalized = slugify(location.anchor);
          const heading = Array.from(
            scroller.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")
          ).find(
            (candidate) =>
              candidate.id === location.anchor ||
              slugify(candidate.textContent ?? "") === normalized
          );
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
    for (const location of historyLocations) {
      if (location.path === currentPath || seen.has(location.path)) continue;
      seen.add(location.path);
      paths.push(location.path);
    }
    return paths;
  }, [currentPath, historyLocations]);

  const clearSelection = useCallback((path?: string) => {
    setSelectedPath((current) => (path == null || current === path ? null : current));
  }, []);

  const isSelected = useCallback(
    (path: string) => currentPathRef.current === path,
    [currentPathRef]
  );
  const selectFile = useCallback(
    (path: string) => {
      navigateTo(path, null);
    },
    [navigateTo]
  );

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
