import { useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { ChevronDown } from "@/components/icons";
import { Stack } from "@/components/layout/Layout";
import { ICON } from "@/lib/theme/icons";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { countOf } from "@arden-hq/std/count";
import clsx from "clsx";

const CODE_OVERSHOOT_LINES = 10;

interface HeldOpen {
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
    const box = (pre.closest("[data-fenced]") ?? pre).getBoundingClientRect();
    const start = box.top - top;
    const end = box.bottom - top;
    if (start >= height || end <= height) continue;
    if (end - height <= CODE_OVERSHOOT_LINES * lineHeight) height = end;
    else if (start >= lineHeight) height = start;
    break;
  }
  return Math.ceil(height);
}

function useClampedText(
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
  useResizeObserver(
    ref,
    () => {
      const el = ref.current;
      if (!el) return;
      const fold = foldHeight(el, lines);
      setLimit(el.scrollHeight > fold + 2 ? fold : undefined);
    },
    [lines],
    { beforePaint: true, immediate: true }
  );
  const folded = limit !== undefined && !open;
  useAfterLayout(() => {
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

type ClampedTextProps = {
  lines: number;
  held?: HeldOpen;
  children: ReactNode;
} & ({ presentation?: "inline"; className?: string } | { presentation: "card"; words: number });

const FOLDED_CLASS =
  "data-[folded]:overflow-hidden data-[folded]:[mask-image:linear-gradient(#000_calc(100%-1.5lh),transparent)]";

export function ClampedText(props: ClampedTextProps): React.JSX.Element {
  const { lines, held, children } = props;
  const { clip, over, open, toggle } = useClampedText(lines, held);
  if (props.presentation === "card") {
    return (
      <div className="relative">
        <div
          {...clip}
          className={`${FOLDED_CLASS} overflow-hidden text-ink text-body leading-[var(--leading-reading)]`}
        >
          {children}
        </div>
        {over && (
          <button
            type="button"
            className="w-full flex items-center gap-1.5 pt-2 px-4 pb-2.5 text-muted text-label font-medium hover:text-ink [&_svg]:transition-transform [&_svg]:duration-fast [&_svg]:ease-out aria-[expanded=true]:[&_svg]:rotate-180"
            aria-expanded={open}
            onClick={toggle}
          >
            <span>{open ? "Show less" : "Show all"}</span>
            <ChevronDown size={ICON.SM} aria-hidden />
            <Stack row nowrap push>
              <span className="text-muted type-meta-strong font-normal">
                {countOf(props.words, "word")}
              </span>
            </Stack>
          </button>
        )}
      </div>
    );
  }
  return (
    <>
      <div
        {...clip}
        className={clsx(FOLDED_CLASS, props.className)}
        data-clamp-lines={lines}
        data-clamp-open={open ? "true" : "false"}
      >
        {children}
      </div>
      {over && (
        <button
          type="button"
          className="mt-1 text-[length:var(--text-metadata)] font-medium text-[color:var(--accent-ink)] cursor-default hover:underline"
          aria-expanded={open}
          onClick={toggle}
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}
