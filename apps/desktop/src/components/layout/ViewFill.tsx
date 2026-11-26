import "./view-fill.css";
import type { ReactNode } from "react";

const VIEW_FILL_PLACE = {
  column: "column",
  notice: "notice",
  page: "page",
  pane: "pane",
  screen: "screen",
  cover: "cover"
} as const;
type ViewFillPlace = (typeof VIEW_FILL_PLACE)[keyof typeof VIEW_FILL_PLACE];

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
      className={place === VIEW_FILL_PLACE.page ? "view-fill scroll-frame" : "view-fill"}
      data-place={place}
      data-memory-zone={memoryZone}
      aria-label={label}
      role={announce}
    >
      {place === VIEW_FILL_PLACE.notice ? (
        <div className="view-fill__notice">{children}</div>
      ) : (
        children
      )}
    </Element>
  );
}

export function ViewFillMain({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="view-fill__main">{children}</div>;
}
