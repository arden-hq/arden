import clsx from "clsx";

export function emptyLineClass(centered = false): string {
  return clsx(
    "empty-line flex flex-col gap-2 my-0 py-2 px-[var(--interactive-row-inline-padding)] text-muted text-[length:var(--text-label)] leading-[var(--leading-body)] empty:hidden [.layout-card_&]:p-0 [.layout-card[data-kind=rows]>&]:p-[var(--card-row-inset)] [.rail-content>&]:my-0 [.rail-content>&]:p-0",
    centered ? "min-h-24 items-center justify-center text-center" : "items-start"
  );
}
