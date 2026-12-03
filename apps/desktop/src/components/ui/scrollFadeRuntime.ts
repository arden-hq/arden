interface FadeReach {
  readonly start?: number | undefined;
  readonly end?: number | undefined;
  readonly x?: boolean | undefined;
  readonly protect?: (() => HTMLElement | undefined) | undefined;
}

export const SCROLL_FADE = "scroll-fade";
export const SCROLL_FADE_OPTIONS = {
  className: SCROLL_FADE,
  columnReverse: "column-reverse",
  childListType: "childList"
} as const;

interface ScrollFadeRuntime {
  readonly watchFade: (scroller: HTMLElement, reach?: FadeReach) => () => void;
  readonly fadeEdges: (scroller: HTMLElement, reach?: FadeReach) => () => void;
}

export function createScrollFadeRuntime({
  className,
  columnReverse,
  childListType
}: typeof SCROLL_FADE_OPTIONS): ScrollFadeRuntime {
  function fadeReach(
    scrollTop: number,
    scrollHeight: number,
    clientHeight: number,
    start: number,
    end: number,
    reversed: boolean
  ): { readonly top: number; readonly bottom: number } {
    const overflow = scrollHeight - clientHeight;
    if (overflow <= 1) return { top: 0, bottom: 0 };
    const fromStart = Math.min(overflow, Math.max(0, reversed ? scrollTop + overflow : scrollTop));
    return { top: Math.min(fromStart, start), bottom: Math.min(overflow - fromStart, end) };
  }

  const X_REACH = 32;

  function watchFade(scroller: HTMLElement, reach: FadeReach = {}): () => void {
    if (reach.start !== undefined)
      scroller.style.setProperty("--scroll-edge-start", `${reach.start}px`);
    if (reach.end !== undefined) scroller.style.setProperty("--scroll-edge-end", `${reach.end}px`);
    if (reach.x) scroller.toggleAttribute("data-fade-x", true);
    let start = 0;
    let end = 0;
    let reversed = false;
    const ramps = { top: -1, bottom: -1, left: -1, right: -1 };
    const writeRamp = (edge: keyof typeof ramps, value: number) => {
      if (ramps[edge] === value) return;
      ramps[edge] = value;
      scroller.style.setProperty(`--sf-${edge}`, `${value}px`);
    };
    const write = () => {
      const { top, bottom } = fadeReach(
        scroller.scrollTop,
        scroller.scrollHeight,
        scroller.clientHeight,
        start,
        end,
        reversed
      );
      const sideways = reach.x ? scroller.scrollWidth - scroller.clientWidth : 0;
      const scrollLeft = reach.x ? scroller.scrollLeft : 0;
      const left = sideways > 1 ? Math.min(Math.max(0, scrollLeft), X_REACH) : 0;
      const right = sideways > 1 ? Math.min(Math.max(0, sideways - scrollLeft), X_REACH) : 0;
      writeRamp("top", top);
      writeRamp("bottom", bottom);
      if (!reach.x) return;
      const protectedElement = reach.protect?.();
      const viewport = protectedElement ? scroller.getBoundingClientRect() : undefined;
      const protectedRect = protectedElement?.getBoundingClientRect();
      const leftRoom =
        viewport &&
        protectedRect &&
        protectedRect.left >= viewport.left &&
        protectedRect.left < viewport.right
          ? protectedRect.left - viewport.left
          : left;
      const rightRoom =
        viewport &&
        protectedRect &&
        protectedRect.right <= viewport.right &&
        protectedRect.right > viewport.left
          ? viewport.right - protectedRect.right
          : right;
      writeRamp("left", Math.min(left, leftRoom));
      writeRamp("right", Math.min(right, rightRoom));
    };
    const measure = () => {
      const styles = getComputedStyle(scroller);
      start = parseFloat(styles.getPropertyValue("--scroll-edge-start")) || 0;
      end = parseFloat(styles.getPropertyValue("--scroll-edge-end")) || 0;
      reversed = styles.flexDirection === columnReverse;
      write();
    };
    const resize = new ResizeObserver(measure);
    const watch = () => {
      resize.disconnect();
      resize.observe(scroller, { box: "border-box" });
      for (const child of scroller.children) resize.observe(child);
    };
    const rows = new MutationObserver((records) => {
      if (records.some((record) => record.type === childListType && record.target === scroller))
        watch();
      measure();
    });
    watch();
    rows.observe(scroller, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden"]
    });
    measure();
    const onWheel = (event: WheelEvent) => {
      if (!reach.x || event.ctrlKey) return;
      if (scroller.scrollWidth <= scroller.clientWidth + 1) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) return;
      const before = scroller.scrollLeft;
      scroller.scrollLeft += event.deltaY;
      if (scroller.scrollLeft !== before) event.preventDefault();
    };
    scroller.addEventListener("scroll", write, { passive: true });
    scroller.addEventListener("input", measure);
    if (reach.x) scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      scroller.removeEventListener("scroll", write);
      scroller.removeEventListener("input", measure);
      if (reach.x) scroller.removeEventListener("wheel", onWheel);
      resize.disconnect();
      rows.disconnect();
      scroller.style.removeProperty("--sf-top");
      scroller.style.removeProperty("--sf-bottom");
      if (reach.x) {
        scroller.removeAttribute("data-fade-x");
        scroller.style.removeProperty("--sf-left");
        scroller.style.removeProperty("--sf-right");
      }
      if (reach.start !== undefined) scroller.style.removeProperty("--scroll-edge-start");
      if (reach.end !== undefined) scroller.style.removeProperty("--scroll-edge-end");
    };
  }

  function fadeEdges(scroller: HTMLElement, reach: FadeReach = {}): () => void {
    scroller.classList.add(className);
    const stop = watchFade(scroller, reach);
    return () => {
      stop();
      scroller.classList.remove(className);
    };
  }

  return { watchFade, fadeEdges };
}
