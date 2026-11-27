import { useCallback, useRef, type RefObject } from "react";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOncePerFrame } from "@/lib/react/useFrames";

const observers = new WeakMap<HTMLElement, () => void>();

function releaseComposerLayout({ body }: { body: HTMLElement }): void {
  observers.get(body)?.();
  observers.delete(body);
}

function measureComposerLayout({ body }: { body: HTMLElement }): void {
  const editor = body.querySelector<HTMLElement>(".board-composer__editor");
  const gap = body.querySelector<HTMLElement>(".composer-controls__space");
  const envelope = body.closest<HTMLElement>(".height-glide");
  if (!editor || !gap || !envelope) return;
  const bounds = body.getBoundingClientRect();
  if (bounds.width <= 0) return;
  const free = gap.getBoundingClientRect();
  body.style.setProperty("--composer-text-start", `${free.left - bounds.left}px`);
  body.style.setProperty("--composer-text-end", `${bounds.right - free.right}px`);

  const wasWide = body.hasAttribute("data-wide");
  const row = body.querySelector<HTMLElement>(".board-composer__input-row");
  if (!row) return;
  const painted = getComputedStyle(row);
  const start = painted.paddingInlineStart;
  const end = painted.paddingInlineEnd;
  row.style.transition = "none";
  body.removeAttribute("data-wide");
  body.removeAttribute("data-expanded");
  body.style.removeProperty("height");
  const lineHeight = parseFloat(getComputedStyle(editor).lineHeight);
  const expanded = editor.scrollHeight > lineHeight * 1.5;
  body.toggleAttribute("data-expanded", expanded);
  body.toggleAttribute("data-wide", expanded);
  const targetHeight = body.getBoundingClientRect().height;
  const availableHeight = envelope.getBoundingClientRect().height;
  const collapsing =
    !expanded &&
    (wasWide || body.hasAttribute("data-collapsing")) &&
    (Math.abs(parseFloat(start) - (free.left - bounds.left)) > 0.5 ||
      Math.abs(parseFloat(end) - (bounds.right - free.right)) > 0.5);
  body.toggleAttribute("data-collapsing", collapsing);
  body.toggleAttribute("data-expanded", expanded || collapsing);
  body.style.height = `${collapsing ? availableHeight : targetHeight}px`;
  body.toggleAttribute("data-wide", expanded && (wasWide || availableHeight >= targetHeight - 0.5));
  row.style.paddingInlineStart = start;
  row.style.paddingInlineEnd = end;
  row.getBoundingClientRect();
  row.style.removeProperty("transition");
  row.style.removeProperty("padding-inline-start");
  row.style.removeProperty("padding-inline-end");

  if (observers.has(body)) return;
  const updateRoom = () => {
    const toolbar = body.querySelector<HTMLElement>(".composer-controls");
    if (!toolbar) return;
    body.style.setProperty(
      "--composer-text-room",
      `${Math.max(0, toolbar.getBoundingClientRect().top - row.getBoundingClientRect().top)}px`
    );
  };
  const observer = new ResizeObserver(updateRoom);
  observer.observe(envelope);
  updateRoom();
  const onTransitionEnd = (event: TransitionEvent) => {
    if (
      (event.target === envelope && event.propertyName === "height") ||
      (event.target === row && event.propertyName.startsWith("padding"))
    ) {
      measureComposerLayout({ body });
    }
  };
  envelope.addEventListener("transitionend", onTransitionEnd);
  observers.set(body, () => {
    observer.disconnect();
    envelope.removeEventListener("transitionend", onTransitionEnd);
  });
}

export function useComposerLayout({
  bodyRef,
  content
}: {
  bodyRef: RefObject<HTMLDivElement | null>;
  content: readonly unknown[];
}): void {
  const measure = useCallback(() => {
    const body = bodyRef.current;
    if (body) measureComposerLayout({ body });
  }, [bodyRef]);

  useEventListener(
    bodyRef,
    "input",
    (event) => {
      const editor = bodyRef.current?.querySelector(".board-composer__editor");
      if (editor !== undefined && event.target === editor) queueMicrotask(measure);
    },
    { beforePaint: true }
  );

  const width = useRef<number | null>(null);
  const frame = useOncePerFrame(measure);
  useAfterLayout(() => {
    const body = bodyRef.current;
    if (!body) return;
    width.current = body.clientWidth;
    return () => {
      releaseComposerLayout({ body });
      frame.cancel();
    };
  }, [bodyRef, measure]);
  useResizeObserver(
    bodyRef,
    () => {
      const body = bodyRef.current;
      if (!body || body.clientWidth === width.current) return;
      width.current = body.clientWidth;
      frame.request();
    },
    [bodyRef, measure],
    { beforePaint: true }
  );
  useAfterLayout(measure, [measure, ...content]);
}
