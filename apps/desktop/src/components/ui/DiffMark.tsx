import clsx from "clsx";
import type { ReactNode } from "react";
import { WORD_DIFF_CHANGE, type WordDiffChange } from "@/components/ui/DiffMarkValues";

export function DiffMark({
  change,
  className,
  children
}: {
  change: WordDiffChange;
  className?: string | undefined;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <mark
      data-change={change}
      className={clsx(
        "rounded-mark px-0.5 text-inherit",
        change === WORD_DIFF_CHANGE.added
          ? "bg-ok-soft"
          : "bg-bad-soft line-through decoration-bad/50",
        className
      )}
    >
      {children}
    </mark>
  );
}
