import type { ReactNode } from "react";
import { useClampedText, type HeldOpen } from "@/components/ui/useClampedText";
import { ChevronDown } from "@/components/icons";
import { Stack } from "@/components/layout/Layout";
import { ICON } from "@/lib/theme/icons";
import { countOf } from "@arden-hq/std/count";
import clsx from "clsx";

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
          className={`${FOLDED_CLASS} text-ink text-base leading-[var(--leading-reading)]`}
        >
          {children}
        </div>
        {over && (
          <button
            type="button"
            className="text-muted text-sm font-medium hover:text-ink [&_svg]:transition-transform [&_svg]:duration-fast [&_svg]:ease-out aria-[expanded=true]:[&_svg]:rotate-180"
            aria-expanded={open}
            onClick={toggle}
          >
            <span>{open ? "Show less" : "Show all"}</span>
            <ChevronDown size={ICON.SM} aria-hidden />
            <Stack row nowrap push>
              <span className="text-muted [font:var(--type-meta-strong)] font-normal">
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
          className="mt-1 text-[length:var(--text-metadata)] font-medium text-[var(--accent-ink)] cursor-default hover:underline"
          aria-expanded={open}
          onClick={toggle}
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}
