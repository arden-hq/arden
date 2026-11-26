import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { DrawnQuestion } from "@/lib/navigation/chatLanding";
import type { PlacedProposals } from "@/domain/chat/proposalPlacement";
import { useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { traceChatRowMeasurement } from "@/lib/dom/chatOpenPerformance";
import type { ScrollEngine, ScrollWindowPort } from "@/lib/dom/scrollEngineTypes";
import { chatRowHeights } from "@/features/chat/lib/chatRowHeights";
import {
  buildChatVirtualLayout,
  chatGapLadderAt,
  chatOpeningIndexes,
  chatRowEdges,
  chatWindowSegments,
  knownChatGapLadder,
  planChatWindow,
  recordChatRowHeights,
  sameChatGapLadder,
  sameChatRowEdges,
  visibleChatRange,
  type ChatGapLadder,
  type ChatRowEdges,
  type ChatVirtualEntry,
  type ChatVirtualLayout,
  type ChatWindowSegment
} from "@/features/chat/lib/chatVirtualizer";
import { useAfterLayout } from "@/lib/react/observeLayout";

export type ChatWindowOpening =
  | { readonly kind: "tail" }
  | { readonly kind: "row"; readonly index: number };

let lastViewportPx: number | undefined;

function rowGeometry(widthPx: number): string {
  return `${widthPx}:${document.documentElement.dataset.readingSize ?? ""}`;
}

interface MeasuredRows {
  readonly heights: ReadonlyMap<string, number>;
  readonly edges: ReadonlyMap<string, ChatRowEdges>;
}

interface Committed {
  layout: ChatVirtualLayout;
  dirty: boolean;
  readonly entries: readonly ChatVirtualEntry[];
  readonly gaps: ChatGapLadder;
  readonly drawn: readonly number[];
  readonly pinned: readonly number[];
}

export function useChatWindow({
  sessionId,
  entries,
  layoutContent,
  engine,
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
  const [measured, setMeasured] = useState<MeasuredRows>(() => ({
    heights: restored?.heights ?? new Map<string, number>(),
    edges: new Map<string, ChatRowEdges>()
  }));
  const measuredRef = useRef(measured);
  const keptGeometryRef = useRef(restored?.geometry);
  const geometryRef = useRef<string | undefined>(undefined);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const [gaps, setGaps] = useState<ChatGapLadder>(knownChatGapLadder);
  const [drawnKeys, setDrawnKeys] = useState<ReadonlySet<string> | undefined>(undefined);

  const layout = useMemo(
    () => buildChatVirtualLayout(entries, measured.heights, gaps, measured.edges),
    [entries, gaps, measured]
  );
  const pinnedIndex = pinnedKey === undefined ? undefined : layout.indexByKey.get(pinnedKey);
  const pinned = useMemo(() => (pinnedIndex === undefined ? [] : [pinnedIndex]), [pinnedIndex]);
  const drawn = useMemo(() => {
    const kept =
      drawnKeys === undefined
        ? []
        : [...drawnKeys].flatMap((key) => {
            const index = layout.indexByKey.get(key);
            return index === undefined ? [] : [index];
          });
    const base =
      kept.length > 0
        ? kept
        : chatOpeningIndexes({
            layout,
            heightPx: lastViewportPx ?? window.innerHeight,
            at: opening.kind === "row" && opening.index < layout.keys.length ? opening : TAIL
          });
    return [...new Set([...base, ...pinned])].sort((left, right) => left - right);
  }, [drawnKeys, layout, opening, pinned]);
  const segments = useMemo(() => chatWindowSegments(layout, drawn, gaps), [drawn, gaps, layout]);

  const committedRef = useRef<Committed | undefined>(undefined);
  const requestedRef = useRef("");
  useAfterLayout(() => {
    committedRef.current = {
      layout,
      dirty: measuredRef.current !== measured,
      entries,
      gaps,
      drawn,
      pinned
    };
    requestedRef.current = signature(layout, drawn);
  });

  const [port] = useState<ScrollWindowPort>(() => {
    const live = (committed: Committed): ChatVirtualLayout => {
      if (committed.dirty) {
        committed.layout = buildChatVirtualLayout(
          committed.entries,
          measuredRef.current.heights,
          committed.gaps,
          measuredRef.current.edges
        );
        committed.dirty = false;
      }
      return committed.layout;
    };
    const request = (next: ChatVirtualLayout, indexes: readonly number[], flush: boolean) => {
      const key = signature(next, indexes);
      const changed = key !== requestedRef.current;
      requestedRef.current = key;
      const publish = () => {
        setMeasured(measuredRef.current);
        if (changed) setDrawnKeys(new Set(indexes.flatMap((index) => next.keys[index] ?? [])));
      };
      if (flush) flushSync(publish);
      else publish();
    };
    return {
      reveal: (key) => {
        const committed = committedRef.current;
        const index = committed?.layout.indexByKey.get(key);
        if (!committed || index === undefined) return false;
        if (committed.drawn.includes(index)) return true;
        const around = chatOpeningIndexes({
          layout: committed.layout,
          heightPx: lastViewportPx ?? window.innerHeight,
          at: { kind: "row", index }
        });
        const indexes = [...new Set([...committed.drawn, ...around])].sort(
          (left, right) => left - right
        );
        request(committed.layout, indexes, false);
        return true;
      },
      rowKey: (key) => {
        const layout = committedRef.current?.layout;
        const index = layout?.indexByKey.get(key);
        return index === undefined ? undefined : layout?.keys[index];
      },
      viewportMoved: ({ scroller, flush, keep }) => {
        const committed = committedRef.current;
        const node = windowRef.current;
        if (!committed || !node) return;
        lastViewportPx = scroller.clientHeight;
        const before = live(committed);
        const topPx = scroller.getBoundingClientRect().top - node.getBoundingClientRect().top;
        const measured = measuredRef.current;
        const {
          layout: current,
          drawn: next,
          heights
        } = planChatWindow({
          layout: before,
          entries: committed.entries,
          heights: measured.heights,
          ladder: committed.gaps,
          edges: measured.edges,
          pagePx: drawnRowHeights(node),
          topPx,
          heightPx: scroller.clientHeight,
          pinned: [...committed.pinned, ...keep.flatMap((key) => before.indexByKey.get(key) ?? [])]
        });
        if (heights !== measured.heights) measuredRef.current = { ...measured, heights };
        committed.layout = current;
        const visible = visibleChatRange({
          layout: current,
          scrollTopPx: topPx,
          viewportHeightPx: scroller.clientHeight,
          overscanCount: 0
        });
        let blank = false;
        for (let index = visible.startIndex; index < visible.endIndex; index += 1)
          if (!committed.drawn.includes(index)) blank = true;
        request(current, next, flush && blank);
      },
      rowMeasured: ({ key, element, heightPx, widthPx }) => {
        traceChatRowMeasurement(element);
        const committed = committedRef.current;
        if (!committed) return;
        const measured = measuredRef.current;
        const edged = recordEdges(measured, key, element);
        const geometry = rowGeometry(widthPx);
        const previous = geometryRef.current ?? keptGeometryRef.current;
        keptGeometryRef.current = undefined;
        geometryRef.current = geometry;
        const geometryChanged = previous !== undefined && previous !== geometry;
        const known = committed.layout.indexByKey.has(key);
        const heights = recordChatRowHeights({
          heights: geometryChanged ? new Map<string, number>() : measured.heights,
          rows: geometryChanged || known ? [[key, heightPx]] : []
        });
        const next = heights === measured.heights ? edged : { ...edged, heights };
        measuredRef.current = next;
        if (next !== measured) committed.dirty = true;
        if (edged !== measured || geometryChanged) flushSync(() => setMeasured(next));
      }
    };
  });

  useAfterLayout(() => {
    engine.bindWindow(port);
    return () => engine.bindWindow(undefined);
  }, [engine, port]);
  useAfterLayout(() => {
    const committed = committedRef.current;
    const node = windowRef.current;
    if (committed && node) {
      const measured = measuredRef.current;
      let next = measured;
      for (const row of node.children)
        if (row instanceof HTMLElement && row.dataset.scrollKey !== undefined)
          next = recordEdges(next, row.dataset.scrollKey, row);
      if (next !== measured) {
        measuredRef.current = next;
        committed.dirty = true;
        setMeasured(next);
        return;
      }
    }
    engine.reconcile();
  }, [engine, segments, layoutContent]);

  useAfterLayout(() => {
    if (sessionId === null) return;
    return () => {
      const geometry = geometryRef.current;
      if (geometry === undefined) return;
      chatRowHeights.keep(sessionId, {
        geometry,
        heights: measuredRef.current.heights,
        liveKeys: committedRef.current?.layout.keys ?? []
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

  const keyAt = useCallback((index: number) => layout.keys[index], [layout]);
  return { segments, firstIndex: drawn[0], keyAt, attachWindow };
}

const TAIL: ChatWindowOpening = { kind: "tail" };

function signature(layout: ChatVirtualLayout, indexes: readonly number[]): string {
  return indexes.map((index) => layout.keys[index]).join("\n");
}

function drawnRowHeights(node: HTMLElement): Map<string, number> {
  const heights = new Map<string, number>();
  for (const row of node.children)
    if (row instanceof HTMLElement && row.dataset.scrollKey !== undefined)
      heights.set(row.dataset.scrollKey, Math.max(1, row.getBoundingClientRect().height));
  return heights;
}

function recordEdges(measured: MeasuredRows, key: string, element: HTMLElement): MeasuredRows {
  const next = chatRowEdges(element);
  if (sameChatRowEdges(measured.edges.get(key), next)) return measured;
  const edges = new Map(measured.edges);
  edges.set(key, next);
  return { ...measured, edges };
}
