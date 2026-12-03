import type { ReactNode } from "react";
import clsx from "clsx";

type ViewFillPlace = "column" | "notice" | "page" | "pane" | "screen" | "cover";

const PLACE_CLASS: Record<ViewFillPlace, string> = {
  column: "absolute inset-0 overflow-hidden flex flex-col bg-transparent",
  notice: "absolute inset-0 overflow-hidden grid place-items-center bg-transparent",
  page: "absolute inset-0 overflow-hidden scroll-frame bg-bg",
  pane: "absolute inset-0 overflow-hidden bg-transparent",
  screen: "fixed inset-0 grid place-items-center p-10 overflow-visible bg-bg",
  cover: "fixed inset-0 grid place-items-center p-10 overflow-visible z-[var(--z-sheet)] bg-bg"
};

export function ViewFill({
  as = "div",
  place,
  memoryZone,
  label,
  announce,
  children
}: {
  as?: "div" | "section" | "main";
  place: ViewFillPlace;
  memoryZone?: "workspace";
  label?: string;
  announce?: "alert";
  children: ReactNode;
}): React.JSX.Element {
  const Element = as;
  return (
    <Element
      className={clsx("text-ink", PLACE_CLASS[place])}
      data-place={place}
      data-memory-zone={memoryZone}
      aria-label={label}
      role={announce}
    >
      {place === "notice" ? (
        <div className="w-[min(32rem,calc(100%-2rem))] text-muted">{children}</div>
      ) : (
        children
      )}
    </Element>
  );
}

export function ViewFillMain({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="relative flex-1 min-w-0 min-h-0">{children}</div>;
}
