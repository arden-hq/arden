import type { RefObject } from "react";
import { useElementBinding } from "@/lib/react/observeLayout";
import { createScrollFadeRuntime, SCROLL_FADE, SCROLL_FADE_OPTIONS } from "./scrollFadeRuntime";

export { SCROLL_FADE };
export const { watchFade, fadeEdges } = createScrollFadeRuntime(SCROLL_FADE_OPTIONS);

export function useScrollFade(
  scrollerRef: RefObject<HTMLElement | null>,
  on: boolean,
  mount?: unknown
): void {
  useElementBinding(
    scrollerRef,
    () => {
      const element = scrollerRef.current;
      const scrolls = element && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY);
      return scrolls ? fadeEdges(element) : undefined;
    },
    [mount],
    { enabled: on, beforePaint: true }
  );
}
