import "./view-fill.css";
import type { ReactNode } from "react";

type ViewFillPlace = "column" | "notice" | "page" | "pane" | "screen" | "cover";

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
      className={place === "page" ? "view-fill scroll-frame" : "view-fill"}
      data-place={place}
      data-memory-zone={memoryZone}
      aria-label={label}
      role={announce}
    >
      {place === "notice" ? <div className="view-fill__notice">{children}</div> : children}
    </Element>
  );
}

export function ViewFillMain({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="view-fill__main">{children}</div>;
}
