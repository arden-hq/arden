import { useRef, type ReactNode } from "react";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import "@/components/layout/height-glide.css";

export function HeightGlide({
  snap,
  pin,
  motion = "base",
  children
}: {
  snap: boolean;
  pin: "start" | "end";
  motion?: "base" | "fast";
  children: ReactNode;
}): React.JSX.Element {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

  const mountedRef = useRef(false);
  useAfterLayout(() => {
    const outer = outerRef.current;
    if (!outer) return;
    const mounted = mountedRef.current;
    mountedRef.current = true;
    if (snap) outer.style.removeProperty("height");
    else if (mounted) outer.style.height = getComputedStyle(outer).height;
  }, [snap]);

  useResizeObserver(
    () => (outerRef.current ? [innerRef.current] : []),
    ([entry]) => {
      const outer = outerRef.current;
      const inner = innerRef.current;
      if (snap || !outer || !inner) return;
      const height = entry?.borderBoxSize[0]?.blockSize ?? inner.offsetHeight;
      // oxlint-disable-next-line arden/source-contracts -- an auto box already stands at this height; otherwise it sets a transition's target and this frame still lays out the old height
      outer.style.height = `${height}px`;
    },
    [],
    { beforePaint: true }
  );

  return (
    <div
      ref={outerRef}
      className="height-glide"
      data-pin={pin}
      data-motion={motion}
      data-snap={snap ? "" : undefined}
    >
      <div ref={innerRef} className="height-glide__content">
        {children}
      </div>
    </div>
  );
}
