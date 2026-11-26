import type { ReactNode } from "react";
import { useClampedText, type HeldOpen } from "@/components/ui/useClampedText";
import { ChevronDown } from "@/components/icons";
import { Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import { countOf } from "@arden-hq/std/count";
import clsx from "clsx";
import "./clamped-text.css";

const CLAMPED_TEXT_PRESENTATION = { inline: "inline", card: "card" } as const;

type ClampedTextProps = {
  lines: number;
  held?: HeldOpen;
  children: ReactNode;
} & (
  | { presentation?: typeof CLAMPED_TEXT_PRESENTATION.inline; className?: string }
  | { presentation: typeof CLAMPED_TEXT_PRESENTATION.card; words: number }
);

export function ClampedText(props: ClampedTextProps): React.JSX.Element {
  const { lines, held, children } = props;
  const { clip, over, open, toggle } = useClampedText(lines, held);
  if (props.presentation === CLAMPED_TEXT_PRESENTATION.card) {
    return (
      <div className="clamped-text-card">
        <div {...clip} className="clamped-text clamped-text-card__body">
          {children}
        </div>
        {over && (
          <Button
            variant="bare"
            className="clamped-text-card__toggle"
            aria-expanded={open}
            onClick={toggle}
          >
            <span>{open ? "Show less" : "Show all"}</span>
            <ChevronDown size={ICON.SM} aria-hidden />
            <Stack row nowrap push>
              <span className="clamped-text-card__count">{countOf(props.words, "word")}</span>
            </Stack>
          </Button>
        )}
      </div>
    );
  }
  return (
    <>
      <div
        {...clip}
        className={clsx("clamped-text", props.className)}
        data-clamp-lines={lines}
        data-clamp-open={open ? "true" : "false"}
      >
        {children}
      </div>
      {over && (
        <button type="button" className="clamped-text__more" aria-expanded={open} onClick={toggle}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}
