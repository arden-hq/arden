import type { ReactElement, ReactNode } from "react";
import "./icon-tile.css";

export function IconTile({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="icon-tile" aria-hidden>
      {children}
    </span>
  );
}
