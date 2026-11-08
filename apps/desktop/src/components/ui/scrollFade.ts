import { useLayoutEffect, useRef, type RefObject } from "react";
import { createScrollFadeRuntime, SCROLL_FADE } from "./scrollFadeRuntime";

export { SCROLL_FADE };
export const { watchFade, fadeEdges } = createScrollFadeRuntime({ className: SCROLL_FADE });

export function useScrollFade(
  scrollerRef: RefObject<HTMLElement | null>,
  on: boolean,
  mount?: unknown
): void {
  const held = useRef<{
    readonly element: HTMLElement | null;
    readonly mount: unknown;
    readonly stop: (() => void) | undefined;
  } | null>(null);
  useLayoutEffect(() => {
    const element = on ? scrollerRef.current : null;
    if (held.current?.element === element && held.current.mount === mount) return;
    held.current?.stop?.();
    const scrolls = element && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY);
    held.current = { element, mount, stop: scrolls ? fadeEdges(element) : undefined };
  });
  useLayoutEffect(
    () => () => {
      held.current?.stop?.();
      held.current = null;
    },
    []
  );
}
