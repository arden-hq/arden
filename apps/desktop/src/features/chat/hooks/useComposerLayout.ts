import { useCallback, useLayoutEffect, type RefObject } from "react";
import { measureComposerLayout, releaseComposerLayout } from "@/features/chat/lib/composerLayout";

export function useComposerLayout({
  bodyRef
}: {
  bodyRef: RefObject<HTMLDivElement | null>;
}): () => void {
  const measure = useCallback(() => {
    const body = bodyRef.current;
    if (body) measureComposerLayout({ body });
  }, [bodyRef]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const editor = body.querySelector<HTMLElement>(".board-composer__editor");
    // Browser placeholder cleanup can change line geometry without changing
    // the serialized draft, so draft subscriptions alone are insufficient.
    const onInput = () => queueMicrotask(measure);
    editor?.addEventListener("input", onInput);
    let width = body.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (body.clientWidth === width) return;
      width = body.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(body);
    return () => {
      observer.disconnect();
      releaseComposerLayout({ body });
      editor?.removeEventListener("input", onInput);
      cancelAnimationFrame(frame);
    };
  }, [bodyRef, measure]);
  return measure;
}
