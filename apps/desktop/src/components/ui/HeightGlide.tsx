import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useLatest } from "@/lib/react/useLatest";

export function HeightGlide({
  snap,
  pin,
  children
}: {
  snap: boolean;
  pin: "start" | "end";
  children: ReactNode;
}) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const snapRef = useLatest(snap);

  const mountedRef = useRef(false);
  useLayoutEffect(() => {
    const outer = outerRef.current;
    if (!outer) return;
    const mounted = mountedRef.current;
    mountedRef.current = true;
    if (snap) outer.style.removeProperty("height");
    else if (mounted) outer.style.height = getComputedStyle(outer).height;
  }, [snap]);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const observer = new ResizeObserver(([entry]) => {
      if (snapRef.current) return;
      const height = entry?.borderBoxSize[0]?.blockSize ?? inner.offsetHeight;
      // oxlint-disable-next-line arden/source-contracts -- an auto box already stands at this height; otherwise it sets a transition's target and this frame still lays out the old height
      outer.style.height = `${height}px`;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [snapRef]);

  return (
    <div ref={outerRef} className="height-glide" data-pin={pin} data-snap={snap ? "" : undefined}>
      <div ref={innerRef} className="height-glide__content">
        {children}
      </div>
    </div>
  );
}
