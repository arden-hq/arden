import clsx from "clsx";
import { useRef, type ComponentPropsWithoutRef } from "react";
import { CORNER } from "@/components/layout/corners";
import { useScrollFade } from "@/components/ui/scrollFade";
import { withCssVars } from "@/lib/dom/cssVars";

export interface CodeWellProps extends ComponentPropsWithoutRef<"pre"> {
  padded?: boolean;
  presentation?: "well" | "reading";
  size?: "compact" | "tall";
  tone?: "soft" | "ink";
}

const COMPACT_EDGE_STYLE = withCssVars({
  "--scroll-edge-start": "var(--space-3)",
  "--scroll-edge-end": "var(--space-3)"
});

export function CodeWell({
  padded = true,
  presentation = "well",
  size,
  tone = "soft",
  className,
  ...props
}: CodeWellProps): React.JSX.Element {
  const body = useRef<HTMLPreElement>(null);
  useScrollFade(body, true);
  const reading = presentation === "reading";
  const toneClass = tone === "ink" ? "text-ink" : "text-ink-soft";
  if (reading) {
    return (
      <div
        data-code-presentation={presentation}
        data-code-size={size}
        className={clsx(
          "arden-code-well min-w-0 max-w-full my-0 rounded-house type-code [overflow-wrap:anywhere] whitespace-pre-wrap bg-transparent text-[length:var(--text-label)] leading-[var(--leading-reading)] max-h-none overflow-visible",
          toneClass,
          className
        )}
      >
        <pre
          {...props}
          ref={body}
          className={clsx(
            "my-0 type-[inherit] [white-space:inherit] rounded-[inherit] [overscroll-behavior:inherit] overflow-visible",
            padded ? "p-3" : "p-0"
          )}
        />
      </div>
    );
  }
  let sizeClass = "max-h-[min(40vh,24rem)]";
  if (size === "tall") {
    sizeClass = "max-h-80";
  } else if (size === "compact") {
    sizeClass = padded
      ? "overscroll-contain min-h-[calc(1lh+2*var(--space-3))] max-h-[calc(4lh+2*var(--space-3))]"
      : "overscroll-contain min-h-[1lh] max-h-[4lh]";
  }
  return (
    <div
      data-code-presentation={presentation}
      data-code-size={size}
      data-hangs={padded ? "" : undefined}
      {...CORNER.row}
      className={clsx(
        "arden-code-well scroll-frame min-w-0 max-w-full my-0 type-code [overflow-wrap:anywhere] whitespace-pre-wrap bg-[var(--well)]",
        padded && "[--hang-start:var(--space-3)] [--hang-end:var(--space-3)]",
        toneClass,
        sizeClass,
        className
      )}
    >
      <pre
        {...props}
        ref={body}
        style={size === "compact" ? { ...COMPACT_EDGE_STYLE, ...props.style } : props.style}
        className={clsx(
          "scroll-frame__body my-0 type-[inherit] [white-space:inherit] rounded-[inherit] [overscroll-behavior:inherit]",
          padded ? "p-3" : "p-0"
        )}
      />
    </div>
  );
}
