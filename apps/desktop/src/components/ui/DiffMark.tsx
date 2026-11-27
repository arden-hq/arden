import clsx from "clsx";
import type { ReactNode } from "react";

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
        change === "added" ? "bg-ok-soft" : "bg-bad-soft line-through decoration-bad/50",
        className
      )}
    >
      {children}
    </mark>
  );
}

export type WordDiffChange = "added" | "removed";
