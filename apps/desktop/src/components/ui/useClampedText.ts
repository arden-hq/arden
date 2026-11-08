import { useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";

const CODE_OVERSHOOT_LINES = 10;

export interface HeldOpen {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

function foldHeight(el: HTMLElement, lines: number): number {
  const style = getComputedStyle(el);
  const leading = Number.parseFloat(style.lineHeight);
  const lineHeight = Number.isFinite(leading) ? leading : Number.parseFloat(style.fontSize) * 1.5;
  const frame =
    style.boxSizing === "border-box"
      ? Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom) +
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.borderBottomWidth)
      : 0;
  let height = lines * lineHeight + frame;
  const top = el.getBoundingClientRect().top;
  for (const pre of el.querySelectorAll("pre")) {
    const box = (pre.closest(".code-block") ?? pre).getBoundingClientRect();
    const start = box.top - top;
    const end = box.bottom - top;
    if (start >= height || end <= height) continue;
    if (end - height <= CODE_OVERSHOOT_LINES * lineHeight) height = end;
    else if (start >= lineHeight) height = start;
    break;
  }
  return Math.ceil(height);
}

export function useClampedText(
  lines: number,
  held?: HeldOpen
): {
  readonly clip: {
    readonly ref: Ref<HTMLDivElement>;
    readonly style: CSSProperties | undefined;
    readonly "data-folded": "true" | undefined;
  };
  readonly over: boolean;
  readonly open: boolean;
  readonly toggle: () => void;
} {
  const ref = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState<number | undefined>(undefined);
  const [ownOpen, setOwnOpen] = useState(false);
  const open = held?.open ?? ownOpen;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const fold = foldHeight(el, lines);
      setLimit(el.scrollHeight > fold + 2 ? fold : undefined);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [lines]);
  const folded = limit !== undefined && !open;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !folded || limit === undefined) return;
    const top = el.getBoundingClientRect().top;
    const hidden = [
      ...el.querySelectorAll<HTMLElement>(
        "a[href], button, input, textarea, select, summary, [tabindex]"
      )
    ].filter((node) => node.getBoundingClientRect().top - top >= limit);
    for (const node of hidden) node.inert = true;
    return () => {
      for (const node of hidden) node.inert = false;
    };
  }, [folded, limit]);
  return {
    clip: {
      ref,
      style: folded ? { maxHeight: limit } : undefined,
      "data-folded": folded ? "true" : undefined
    },
    over: limit !== undefined,
    open,
    toggle: () => {
      if (held) held.onOpenChange(!open);
      else setOwnOpen(!open);
    }
  };
}
