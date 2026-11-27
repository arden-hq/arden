import {
  Virtualizer,
  defaultRangeExtractor,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
  type VirtualizerOptions
} from "@tanstack/react-virtual";
import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { PlacedProposals } from "@/domain/chat/proposalPlacement";
import { chatRowHeights } from "@/features/chat/lib/chatRowHeights";
import {
  CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX,
  CHAT_VIRTUAL_OVERSCAN,
  type ChatGapLadder,
  type ChatRowEdges,
  type ChatVirtualEntry,
  type ChatWindowOpening,
  type ChatWindowSegment,
  chatGapLadderAt,
  chatRowEdges,
  computeChatEntryGeometry,
  knownChatGapLadder,
  sameChatGapLadder,
  sameChatRowEdges
} from "@/features/chat/lib/chatVirtualizer";
import { traceChatRowMeasurement } from "@/lib/dom/chatOpenPerformance";
import type { ScrollEngine, ScrollWindowPort } from "@/lib/dom/scrollEngineTypes";
import type { DrawnQuestion } from "@/lib/navigation/chatLanding";
import { useAfterLayout } from "@/lib/react/observeLayout";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";

let lastViewportPx: number | undefined;

function rowGeometry(widthPx: number): string {
  return `${widthPx}:${document.documentElement.dataset.readingSize ?? ""}`;
}

interface VirtualSnapshot {
  readonly items: readonly VirtualItem[];
  readonly totalSize: number;
}

function sameSnapshot(a: VirtualSnapshot, b: VirtualSnapshot): boolean {
  if (a.totalSize !== b.totalSize || a.items.length !== b.items.length) return false;
  for (let index = 0; index < a.items.length; index += 1) {
    const left = a.items[index];
    const right = b.items[index];
    if (
      !left ||
      !right ||
      left.key !== right.key ||
      left.index !== right.index ||
      left.start !== right.start ||
      left.end !== right.end
    ) {
      return false;
    }
  }
  return true;
}

function withMeasuring(flag: { current: boolean }, fn: () => void): void {
  flag.current = true;
  try {
    fn();
  } finally {
    flag.current = false;
  }
}

export function useChatWindow({
  sessionId,
  entries,
  layoutContent,
  engine,
  scrollRef,
  pinnedKey,
  opening
}: {
  readonly sessionId: string | null;
  readonly entries: readonly ChatVirtualEntry[];
  readonly layoutContent: {
    readonly display: ReadonlyMap<string, TranscriptDisplayMeta>;
    readonly blocks: readonly [
      readonly DrawnQuestion[] | undefined,
      readonly PlacedProposals[] | undefined,
      ReadonlySet<string> | undefined
    ];
  };
  readonly engine: ScrollEngine;
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly pinnedKey: string | undefined;
  readonly opening: ChatWindowOpening;
}): {
  readonly segments: readonly ChatWindowSegment[];
  readonly firstIndex: number | undefined;
  readonly keyAt: (index: number) => string | undefined;
  readonly attachWindow: (node: HTMLDivElement | null) => () => void;
  readonly measureRow: (node: HTMLDivElement | null) => void;
} {
  const [restored] = useState(() =>
    sessionId === null ? undefined : chatRowHeights.restore(sessionId)
  );
  const [edges, setEdges] = useState<ReadonlyMap<string, ChatRowEdges>>(() => new Map());
  const edgesRef = useRef(edges);
  const keptGeometryRef = useRef(restored?.geometry);
  const geometryRef = useRef<string | undefined>(undefined);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const [gaps, setGaps] = useState<ChatGapLadder>(knownChatGapLadder);
  const [scrollMargin, setScrollMargin] = useState(0);
  const keepKeysRef = useRef<readonly string[]>([]);
  const revealedKeysRef = useRef<Set<string>>(new Set());
  const measuringRef = useRef(false);

  const entryGeometry = useMemo(() => computeChatEntryGeometry(entries, edges), [entries, edges]);
  const entryGeometryRef = useRef(entryGeometry);
  const entriesRef = useRef(entries);
  const gapsRef = useRef(gaps);

  const pinnedIndex = pinnedKey === undefined ? undefined : entryGeometry.indexByKey.get(pinnedKey);
  const pinnedIndexRef = useRef(pinnedIndex);

  const estimatedHeights = useMemo(
    () =>
      entries.map((entry, index) => {
        const cached = restored?.heights.get(entry.key);
        const gap = entryGeometry.gapsBefore[index] ?? "seam";
        return (
          Math.max(1, cached ?? entry.estimatedHeightPx ?? CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX) +
          gaps[gap]
        );
      }),
    [entries, entryGeometry.gapsBefore, gaps, restored]
  );
  const estimatedHeightsRef = useRef(estimatedHeights);

  const initialOffset = useCallback(() => {
    const viewport = lastViewportPx ?? window.innerHeight;
    const heights = estimatedHeightsRef.current;
    if (opening.kind === "tail") {
      const total = heights.reduce((sum, height) => sum + height, 0);
      return Math.max(0, total - viewport);
    }
    const target = Math.min(opening.index, heights.length - 1);
    let offset = 0;
    for (let index = 0; index < target; index += 1) offset += heights[index] ?? 0;
    return Math.max(0, offset - viewport / 2);
  }, [opening]);

  const buildOptions = useCallback(
    (
      onChange: (instance: Virtualizer<HTMLElement, Element>, sync: boolean) => void
    ): VirtualizerOptions<HTMLElement, Element> => ({
      count: entriesRef.current.length,
      getScrollElement: () => scrollRef.current,
      observeElementRect,
      observeElementOffset,
      scrollToFn: elementScroll,
      getItemKey: (index) => entriesRef.current[index]?.key ?? index,
      estimateSize: (index) =>
        estimatedHeightsRef.current[index] ?? CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX,
      overscan: CHAT_VIRTUAL_OVERSCAN,
      scrollMargin,
      initialOffset,
      measureElement: (element, _entry, instance) => {
        const index = instance.indexFromElement(element);
        const gap = entryGeometryRef.current.gapsBefore[index] ?? "seam";
        return Math.max(1, element.getBoundingClientRect().height) + gapsRef.current[gap];
      },
      rangeExtractor: (range) => {
        const indexes = new Set(defaultRangeExtractor(range));
        const indexByKey = entryGeometryRef.current.indexByKey;
        const count = entriesRef.current.length;
        const pinned = pinnedIndexRef.current;
        if (pinned !== undefined && pinned >= 0 && pinned < count) indexes.add(pinned);
        for (const key of keepKeysRef.current) {
          const index = indexByKey.get(key);
          if (index !== undefined && index >= 0 && index < count) indexes.add(index);
        }
        for (const key of revealedKeysRef.current) {
          const index = indexByKey.get(key);
          if (index !== undefined && index >= 0 && index < count) indexes.add(index);
        }
        return [...indexes].sort((left, right) => left - right);
      },
      onChange
    }),
    [initialOffset, scrollMargin, scrollRef]
  );

  const [snapshot, setSnapshot] = useState<VirtualSnapshot>({ items: [], totalSize: 0 });

  const virtualizerRef = useRef<Virtualizer<HTMLElement, Element> | null>(null);

  const syncSnapshot = useCallback((instance: Virtualizer<HTMLElement, Element>, sync: boolean) => {
    const next: VirtualSnapshot = {
      items: instance.getVirtualItems(),
      totalSize: instance.getTotalSize()
    };
    const commit = () =>
      setSnapshot((previous) => (sameSnapshot(previous, next) ? previous : next));
    if (sync && !measuringRef.current) flushSync(commit);
    else commit();
  }, []);

  useAfterLayout(() => {
    entryGeometryRef.current = entryGeometry;
    entriesRef.current = entries;
    gapsRef.current = gaps;
    pinnedIndexRef.current = pinnedIndex;
    estimatedHeightsRef.current = estimatedHeights;
  });

  useAfterLayout(() => {
    const options = buildOptions(syncSnapshot);
    if (virtualizerRef.current === null) {
      const instance = new Virtualizer(options);
      instance.shouldAdjustScrollPositionOnItemSizeChange = () => false;
      virtualizerRef.current = instance;
      const cleanup = instance._didMount();
      instance._willUpdate();
      syncSnapshot(instance, false);
      return () => {
        cleanup();
        virtualizerRef.current = null;
      };
    }
    return undefined;
  }, []);

  useAfterLayout(() => {
    const instance = virtualizerRef.current;
    if (!instance) return;
    instance.setOptions(buildOptions(syncSnapshot));
    instance._willUpdate();
    syncSnapshot(instance, false);
  }, [buildOptions, entries, entryGeometry, estimatedHeights, gaps, pinnedIndex, syncSnapshot]);

  const segments = useMemo<readonly ChatWindowSegment[]>(() => {
    if (snapshot.items.length === 0) return [];
    const list: ChatWindowSegment[] = [];
    let end = 0;
    for (const item of snapshot.items) {
      const key = entries[item.index]?.key;
      const gap = entryGeometry.gapsBefore[item.index];
      if (key === undefined || gap === undefined) continue;
      const start = item.start - scrollMargin;
      const spacer = start - end;
      if (spacer > 0.5) list.push({ kind: "spacer", key: `spacer:${key}`, heightPx: spacer });
      list.push({
        kind: "row",
        key,
        index: item.index,
        gap,
        joinAbove: entryGeometry.joinsBefore[item.index] === true,
        joinBelow: entryGeometry.joinsBefore[item.index + 1] === true
      });
      end = item.end - scrollMargin;
    }
    const rest = snapshot.totalSize - end;
    if (list.length > 0 && rest > 0.5) {
      list.push({ kind: "spacer", key: "spacer:end", heightPx: rest });
    }
    return list;
  }, [entries, entryGeometry, scrollMargin, snapshot]);

  const firstIndex = snapshot.items[0]?.index;

  const [port] = useState<ScrollWindowPort>(() => ({
    reveal: (key) => {
      const index = entryGeometryRef.current.indexByKey.get(key);
      if (index === undefined) return false;
      const rowKey = entriesRef.current[index]?.key;
      if (rowKey === undefined) return false;
      revealedKeysRef.current.add(rowKey);
      const instance = virtualizerRef.current;
      if (instance) {
        instance.measure();
        syncSnapshot(instance, false);
      }
      return true;
    },
    rowKey: (key) => {
      const index = entryGeometryRef.current.indexByKey.get(key);
      return index === undefined ? undefined : entriesRef.current[index]?.key;
    },
    viewportMoved: ({ scroller, flush, keep }) => {
      lastViewportPx = scroller.clientHeight;
      const node = windowRef.current;
      if (node) {
        const margin = Math.max(
          0,
          Math.round(
            node.getBoundingClientRect().top -
              scroller.getBoundingClientRect().top +
              scroller.scrollTop
          )
        );
        setScrollMargin((current) => (current === margin ? current : margin));
      }
      const nextKeep = keep.filter((key) => entryGeometryRef.current.indexByKey.has(key));
      const prevKeep = keepKeysRef.current;
      const keepChanged =
        nextKeep.length !== prevKeep.length || nextKeep.some((key, at) => key !== prevKeep[at]);
      keepKeysRef.current = nextKeep;
      const instance = virtualizerRef.current;
      if (instance && (keepChanged || flush)) {
        instance.measure();
        syncSnapshot(instance, flush);
      }
    },
    rowMeasured: ({ key, element, heightPx, widthPx }) => {
      traceChatRowMeasurement(element);
      const nextEdges = recordEdges(edgesRef.current, key, element);
      const geometry = rowGeometry(widthPx);
      const previous = geometryRef.current ?? keptGeometryRef.current;
      keptGeometryRef.current = undefined;
      geometryRef.current = geometry;
      const geometryChanged = previous !== undefined && previous !== geometry;
      const instance = virtualizerRef.current;
      if (instance) {
        if (geometryChanged) instance.measurementsCache = [];
        const index = entryGeometryRef.current.indexByKey.get(key);
        if (index !== undefined) {
          const gap = entryGeometryRef.current.gapsBefore[index] ?? "seam";
          withMeasuring(measuringRef, () =>
            instance.resizeItem(index, Math.max(1, heightPx) + gapsRef.current[gap])
          );
        }
      }
      if (nextEdges !== edgesRef.current) {
        edgesRef.current = nextEdges;
        flushSync(() => setEdges(nextEdges));
      }
    }
  }));

  useAfterLayout(() => {
    engine.bindWindow(port);
    return () => engine.bindWindow(undefined);
  }, [engine, port]);

  useAfterLayout(() => {
    const node = windowRef.current;
    const scroller = scrollRef.current;
    if (node && scroller) {
      const margin = Math.max(
        0,
        Math.round(
          node.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop
        )
      );
      if (margin !== scrollMargin) setScrollMargin(margin);
    }
    if (node) {
      let next = edgesRef.current;
      for (const row of node.children) {
        if (row instanceof HTMLElement && row.dataset.scrollKey !== undefined) {
          next = recordEdges(next, row.dataset.scrollKey, row);
        }
      }
      if (next !== edgesRef.current) {
        edgesRef.current = next;
        setEdges(next);
        return;
      }
    }
    engine.reconcile();
  }, [engine, segments, layoutContent, scrollMargin, scrollRef]);

  useAfterLayout(() => {
    if (sessionId === null) return;
    return () => {
      const geometry = geometryRef.current;
      const instance = virtualizerRef.current;
      if (geometry === undefined || !instance) return;
      const heights = new Map<string, number>();
      const currentEntries = entriesRef.current;
      const currentGaps = entryGeometryRef.current.gapsBefore;
      for (const item of instance.measurementsCache) {
        const entry = currentEntries[item.index];
        if (!entry) continue;
        const gap = currentGaps[item.index] ?? "seam";
        heights.set(entry.key, Math.max(1, item.size - gapsRef.current[gap]));
      }
      chatRowHeights.keep(sessionId, {
        geometry,
        heights,
        liveKeys: currentEntries.map((entry) => entry.key)
      });
    };
  }, [sessionId]);

  const attachWindow = useCallback((node: HTMLDivElement | null) => {
    windowRef.current = node;
    if (!node) return () => {};
    const read = () =>
      setGaps((previous) => {
        const next = chatGapLadderAt(node, previous);
        return sameChatGapLadder(previous, next) ? previous : next;
      });
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-reading-size"]
    });
    return () => {
      observer.disconnect();
      windowRef.current = null;
    };
  }, []);

  const measureRow = useCallback((node: HTMLDivElement | null) => {
    const instance = virtualizerRef.current;
    if (!instance) return;
    withMeasuring(measuringRef, () => instance.measureElement(node));
  }, []);

  const keyAt = useCallback((index: number) => entries[index]?.key, [entries]);
  return { segments, firstIndex, keyAt, attachWindow, measureRow };
}

function recordEdges(
  current: ReadonlyMap<string, ChatRowEdges>,
  key: string,
  element: HTMLElement
): ReadonlyMap<string, ChatRowEdges> {
  const next = chatRowEdges(element);
  if (sameChatRowEdges(current.get(key), next)) return current;
  const edges = new Map(current);
  edges.set(key, next);
  return edges;
}
