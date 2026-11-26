import { useOncePerFrame } from "@/lib/react/useFrames";
import { useCallback, useRef, type RefObject } from "react";
import { measureComposerLayout, releaseComposerLayout } from "@/features/chat/lib/composerLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";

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
