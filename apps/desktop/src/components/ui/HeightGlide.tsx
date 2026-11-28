import { useRef, type ReactNode } from "react";
import clsx from "clsx";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";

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
      className={clsx(
        "height-glide relative flex flex-col overflow-clip ease-[var(--smooth-out)]",
        snap ? "transition-none" : "transition-[height]",
        motion === "fast" ? "duration-[var(--motion-snap)]" : "duration-[var(--motion-base)]",
        pin === "end" && "justify-end"
      )}
      data-pin={pin}
      data-motion={motion}
      data-snap={snap ? "" : undefined}
    >
      <div ref={innerRef} className="flex-none">
        {children}
      </div>
    </div>
  );
}
