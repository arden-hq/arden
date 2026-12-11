import {
  Virtualizer,
  defaultRangeExtractor,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type Range,
  type VirtualItem,
  type VirtualizerOptions
} from "@tanstack/react-virtual";
import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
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

function sameSnapshot(a: VirtualSnapshot, b: VirtualSnapshot, scrollMargin: number): boolean {
  if (a.items.length !== b.items.length) return false;
  if (a.items.length === 0) return true;
  let endA = 0;
  let endB = 0;
  for (let index = 0; index < a.items.length; index += 1) {
    const left = a.items[index];
    const right = b.items[index];
    if (!left || !right || left.key !== right.key || left.index !== right.index) return false;
    const rawSpacerA = left.start - scrollMargin - endA;
    const rawSpacerB = right.start - scrollMargin - endB;
    const spacerA = rawSpacerA > 0.5 ? rawSpacerA : 0;
    const spacerB = rawSpacerB > 0.5 ? rawSpacerB : 0;
    if (Math.abs(spacerA - spacerB) > 0.5) return false;
    endA = left.end - scrollMargin;
    endB = right.end - scrollMargin;
  }
  const rawRestA = a.totalSize - endA;
  const rawRestB = b.totalSize - endB;
  const restA = rawRestA > 0.5 ? rawRestA : 0;
  const restB = rawRestB > 0.5 ? rawRestB : 0;
  return Math.abs(restA - restB) <= 0.5;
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
  const scrollMarginRef = useRef(scrollMargin);
  const keepKeysRef = useRef<readonly string[]>([]);
  const revealedKeysRef = useRef<Set<string>>(new Set());
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const measuringRef = useRef(false);
  const notifyOffsetRef = useRef<((offset: number, isScrolling: boolean) => void) | null>(null);

  const entryGeometry = useMemo(() => computeChatEntryGeometry(entries, edges), [entries, edges]);
  const entryGeometryRef = useRef(entryGeometry);
  const entriesRef = useRef(entries);
  const gapsRef = useRef(gaps);

  const pinnedIndex = pinnedKey === undefined ? undefined : entryGeometry.indexByKey.get(pinnedKey);
  const pinnedIndexRef = useRef(pinnedIndex);

  const estimatedHeights = useMemo(
    () =>
      entries.map((entry, index) => {
        if (edges.get(entry.key)?.empty === true) return 0;
        const cached = restored?.heights.get(entry.key);
        const gap = entryGeometry.gapsBefore[index] ?? "seam";
        return (
          Math.max(0, cached ?? entry.estimatedHeightPx ?? CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX) +
          gaps[gap]
        );
      }),
    [edges, entries, entryGeometry.gapsBefore, gaps, restored]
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

  const extractRange = useCallback((range: Range): number[] => {
    const indexes = new Set(defaultRangeExtractor(range));
    const indexByKey = entryGeometryRef.current.indexByKey;
    const count = entriesRef.current.length;
    const pinned = pinnedIndexRef.current;
    if (pinned !== undefined && pinned >= 0 && pinned < count) indexes.add(pinned);
    for (const key of [...keepKeysRef.current, ...revealedKeysRef.current]) {
      const index = indexByKey.get(key);
      if (index !== undefined && index >= 0 && index < count) indexes.add(index);
    }
    return [...indexes].sort((left, right) => left - right);
  }, []);

  const observeOffset = useCallback(
    (
      instance: Virtualizer<HTMLElement, Element>,
      cb: (offset: number, isScrolling: boolean) => void
    ) => {
      notifyOffsetRef.current = cb;
      const stop = observeElementOffset(instance, cb);
      return () => {
        if (notifyOffsetRef.current === cb) notifyOffsetRef.current = null;
        stop?.();
      };
    },
    []
  );

  const buildOptions = useCallback(
    (
      onChange: (instance: Virtualizer<HTMLElement, Element>, sync: boolean) => void
    ): VirtualizerOptions<HTMLElement, Element> => ({
      count: entriesRef.current.length,
      getScrollElement: () => scrollRef.current,
      observeElementRect,
      observeElementOffset: observeOffset,
      scrollToFn: elementScroll,
      getItemKey: (index) => entriesRef.current[index]?.key ?? index,
      estimateSize: (index) =>
        estimatedHeightsRef.current[index] ?? CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX,
      overscan: CHAT_VIRTUAL_OVERSCAN,
      scrollMargin,
      initialOffset,
      rangeExtractor: (range) => extractRange(range),
      onChange
    }),
    [extractRange, initialOffset, observeOffset, scrollMargin, scrollRef]
  );

  const [snapshot, setSnapshot] = useState<VirtualSnapshot>({ items: [], totalSize: 0 });

  const virtualizerRef = useRef<Virtualizer<HTMLElement, Element> | null>(null);

  const syncSnapshot = useCallback((instance: Virtualizer<HTMLElement, Element>, sync: boolean) => {
    const next: VirtualSnapshot = {
      items: instance.getVirtualItems(),
      totalSize: instance.getTotalSize()
    };
    const commit = () =>
      setSnapshot((previous) =>
        sameSnapshot(previous, next, scrollMarginRef.current) ? previous : next
      );
    if (sync && !measuringRef.current) flushSync(commit);
    else commit();
  }, []);

  const keepRowHeights = (measured: string, instance: Virtualizer<HTMLElement, Element>) => {
    const geometry = geometryRef.current;
    if (geometry === undefined) return;
    const heights = new Map<string, number>();
    const { indexByKey, gapsBefore } = entryGeometryRef.current;
    for (const [key, size] of instance.itemSizeCache) {
      if (typeof key !== "string") continue;
      const index = indexByKey.get(key);
      if (index === undefined) continue;
      heights.set(key, Math.max(0, size - gapsRef.current[gapsBefore[index] ?? "seam"]));
    }
    chatRowHeights.keep(measured, {
      geometry,
      heights,
      liveKeys: entriesRef.current.map((entry) => entry.key)
    });
  };

  useAfterLayout(() => {
    if (sessionId === null) return;
    return () => {
      const instance = virtualizerRef.current;
      if (instance) keepRowHeights(sessionId, instance);
    };
  }, [sessionId]);

  useAfterLayout(() => {
    entryGeometryRef.current = entryGeometry;
    entriesRef.current = entries;
    gapsRef.current = gaps;
    pinnedIndexRef.current = pinnedIndex;
    estimatedHeightsRef.current = estimatedHeights;
    scrollMarginRef.current = scrollMargin;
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
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry === undefined) continue;
      const key = entry.key;
      if (edges.get(key)?.empty === true) {
        if (instance.itemSizeCache.get(key) !== 0) {
          withMeasuring(measuringRef, () => instance.resizeItem(index, 0));
        }
        continue;
      }
      const body = measuredHeightsRef.current.get(key);
      if (body === undefined) continue;
      const gap = entryGeometry.gapsBefore[index] ?? "seam";
      const targetSize = body + gaps[gap];
      if (instance.itemSizeCache.get(key) !== targetSize) {
        withMeasuring(measuringRef, () => instance.resizeItem(index, targetSize));
      }
    }
    instance._willUpdate();
    syncSnapshot(instance, false);
  }, [
    buildOptions,
    edges,
    entries,
    entryGeometry,
    estimatedHeights,
    gaps,
    pinnedIndex,
    syncSnapshot
  ]);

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
        joinBelow: entryGeometry.joinsAfter[item.index] === true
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

  const mountedRef = useRef(true);
  const [port] = useState<ScrollWindowPort>(() => {
    const redrawRange = (instance: Virtualizer<HTMLElement, Element>, sync: boolean) => {
      instance.setOptions({ ...instance.options, rangeExtractor: (range) => extractRange(range) });
      syncSnapshot(instance, sync);
    };
    let edgesQueued = false;
    const commitEdges = () => {
      edgesQueued = false;
      if (!mountedRef.current) return;
      const next = edgesRef.current;
      setEdges((current) => (current === next ? current : next));
    };
    return {
      reveal: (key) => {
        const index = entryGeometryRef.current.indexByKey.get(key);
        if (index === undefined) return false;
        const rowKey = entriesRef.current[index]?.key;
        if (rowKey === undefined) return false;
        revealedKeysRef.current.add(rowKey);
        const instance = virtualizerRef.current;
        if (instance) redrawRange(instance, false);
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
        if (instance) {
          if (!flush && Math.abs(scroller.scrollTop - (instance.scrollOffset ?? 0)) >= 0.5) {
            notifyOffsetRef.current?.(scroller.scrollTop, false);
          }
          if (keepChanged) redrawRange(instance, flush);
        }
      },
      rowMeasured: ({ key, element, heightPx, widthPx }) => {
        traceChatRowMeasurement(element);
        const nextEdges = recordEdges(edgesRef.current, key, element);
        const empty = nextEdges.get(key)?.empty === true;
        const geometry = !empty && widthPx > 0 ? rowGeometry(widthPx) : undefined;
        const previous = geometryRef.current ?? keptGeometryRef.current;
        if (geometry !== undefined) {
          keptGeometryRef.current = undefined;
          geometryRef.current = geometry;
        }
        const geometryChanged =
          geometry !== undefined && previous !== undefined && previous !== geometry;
        if (geometryChanged) measuredHeightsRef.current.clear();
        if (empty || heightPx <= 0) measuredHeightsRef.current.delete(key);
        else measuredHeightsRef.current.set(key, heightPx);
        const instance = virtualizerRef.current;
        if (instance) {
          if (geometryChanged) withMeasuring(measuringRef, () => instance.measure());
          const index = entryGeometryRef.current.indexByKey.get(key);
          if (index !== undefined) {
            const gap = empty ? "none" : (entryGeometryRef.current.gapsBefore[index] ?? "seam");
            const size = empty || heightPx <= 0 ? 0 : heightPx + gapsRef.current[gap];
            withMeasuring(measuringRef, () => instance.resizeItem(index, size));
          }
        }
        if (nextEdges !== edgesRef.current) {
          edgesRef.current = nextEdges;
          if (!edgesQueued) {
            edgesQueued = true;
            queueMicrotask(commitEdges);
          }
        }
      }
    };
  });

  useAfterLayout(() => {
    mountedRef.current = true;
    engine.bindWindow(port);
    return () => {
      mountedRef.current = false;
      engine.bindWindow(undefined);
    };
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
      const instance = virtualizerRef.current;
      const measured: Array<{
        readonly key: string;
        readonly empty: boolean;
        readonly heightPx: number;
        readonly widthPx: number;
      }> = [];
      for (const row of node.children) {
        if (row instanceof HTMLElement && row.dataset.scrollKey !== undefined) {
          const key = row.dataset.scrollKey;
          const rect = row.getBoundingClientRect();
          next = recordEdges(next, key, row);
          measured.push({
            key,
            empty: next.get(key)?.empty === true,
            heightPx: Math.max(0, rect.height),
            widthPx: rect.width
          });
        }
      }
      for (const item of measured) {
        const geometry = !item.empty && item.widthPx > 0 ? rowGeometry(item.widthPx) : undefined;
        const previous = geometryRef.current ?? keptGeometryRef.current;
        if (geometry !== undefined) {
          keptGeometryRef.current = undefined;
          geometryRef.current = geometry;
        }
        const geometryChanged =
          geometry !== undefined && previous !== undefined && previous !== geometry;
        if (geometryChanged) measuredHeightsRef.current.clear();
        if (item.empty) measuredHeightsRef.current.delete(item.key);
        else if (item.heightPx > 0) measuredHeightsRef.current.set(item.key, item.heightPx);
        if (!instance) continue;
        if (geometryChanged) withMeasuring(measuringRef, () => instance.measure());
        const index = entryGeometryRef.current.indexByKey.get(item.key);
        if (index === undefined || (!item.empty && item.heightPx <= 0)) continue;
        const gap = item.empty ? "none" : (entryGeometryRef.current.gapsBefore[index] ?? "seam");
        const size = item.empty ? 0 : item.heightPx + gapsRef.current[gap];
        const cached = instance.itemSizeCache.get(item.key);
        if (cached === undefined || Math.abs(cached - size) >= 0.5) {
          withMeasuring(measuringRef, () => instance.resizeItem(index, size));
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

  const keyAt = useCallback((index: number) => entries[index]?.key, [entries]);
  return { segments, firstIndex, keyAt, attachWindow };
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
