import { useCallback, useRef, type RefObject } from "react";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOncePerFrame } from "@/lib/react/useFrames";
import { useLatest } from "@/lib/react/useLatest";
import { serializeEditor } from "@/features/chat/lib/mentionEditor";

interface ComposerMetrics {
  inlineRoomPx: number;
  lineHeightPx: number;
}

function readComposerMetrics(body: HTMLElement): ComposerMetrics | null {
  const editor = body.querySelector<HTMLElement>(".board-composer__editor");
  const gap = body.querySelector<HTMLElement>(".composer-controls__space");
  if (!editor || !gap) return null;
  const bounds = body.getBoundingClientRect();
  if (bounds.width <= 0) return null;
  const free = gap.getBoundingClientRect();
  const lineHeightPx = parseFloat(getComputedStyle(editor).lineHeight);
  const start = `${free.left - bounds.left}px`;
  const end = `${bounds.right - free.right}px`;
  if (body.style.getPropertyValue("--composer-text-start") !== start)
    body.style.setProperty("--composer-text-start", start);
  if (body.style.getPropertyValue("--composer-text-end") !== end)
    body.style.setProperty("--composer-text-end", end);
  return {
    inlineRoomPx: Math.max(0, free.width),
    lineHeightPx: Number.isFinite(lineHeightPx) && lineHeightPx > 0 ? lineHeightPx : 24
  };
}

function isTrailingSentinel(node: ChildNode | undefined): boolean {
  if (!node) return false;
  if (node.nodeName === "BR") return true;
  return node.nodeType === Node.TEXT_NODE && node.nodeValue === "\n";
}

function measureContentWidth(editor: HTMLElement): number {
  let end = editor.childNodes.length;
  while (end > 0 && isTrailingSentinel(editor.childNodes[end - 1])) end -= 1;
  if (end === 0) return 0;
  const range = document.createRange();
  range.setStart(editor, 0);
  range.setEnd(editor, end);
  return range.getBoundingClientRect().width;
}

function shouldExpand(
  body: HTMLElement,
  editor: HTMLElement,
  draft: string,
  metrics: ComposerMetrics
): boolean {
  if (draft.length === 0) return false;
  if (draft.includes("\n")) return true;
  if (editor.scrollHeight > metrics.lineHeightPx * 1.5) return true;
  if (!body.hasAttribute("data-expanded")) return false;
  return measureContentWidth(editor) > Math.max(0, metrics.inlineRoomPx - 2);
}

function applyExpanded(body: HTMLElement, expanded: boolean): void {
  if (body.style.height) body.style.removeProperty("height");
  if (body.hasAttribute("data-expanded") !== expanded)
    body.toggleAttribute("data-expanded", expanded);
}

export function useComposerLayout({
  bodyRef,
  draft,
  content
}: {
  bodyRef: RefObject<HTMLDivElement | null>;
  draft: string;
  content: readonly unknown[];
}): void {
  const widthRef = useRef<number | null>(null);
  const metricsRef = useRef<ComposerMetrics | null>(null);
  const draftRef = useLatest(draft);

  const sync = useCallback(
    (refreshMetrics: boolean, text: string) => {
      const body = bodyRef.current;
      if (!body) return;
      if (refreshMetrics || metricsRef.current === null) {
        const next = readComposerMetrics(body);
        if (next === null) return;
        metricsRef.current = next;
      }
      const editor = body.querySelector<HTMLElement>(".board-composer__editor");
      if (!editor) return;
      applyExpanded(body, shouldExpand(body, editor, text, metricsRef.current));
    },
    [bodyRef]
  );

  useEventListener(
    bodyRef,
    "input",
    (event) => {
      const editor = bodyRef.current?.querySelector<HTMLElement>(".board-composer__editor");
      if (editor && event.target === editor)
        queueMicrotask(() => sync(false, serializeEditor(editor)));
    },
    { beforePaint: true }
  );

  const frame = useOncePerFrame(() => sync(true, draftRef.current));
  useAfterLayout(() => {
    const body = bodyRef.current;
    if (!body) return;
    widthRef.current = body.clientWidth;
    sync(true, draftRef.current);
    return () => {
      frame.cancel();
    };
  }, [bodyRef, sync]);

  useResizeObserver(
    bodyRef,
    () => {
      const body = bodyRef.current;
      if (!body || body.clientWidth === widthRef.current) return;
      widthRef.current = body.clientWidth;
      frame.request();
    },
    [bodyRef, sync],
    { beforePaint: true }
  );

  useAfterLayout(() => {
    sync(false, draft);
  }, [sync, draft, ...content]);
}
