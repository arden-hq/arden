import type { ReactElement, ReactNode } from "react";
import { CORNER } from "./corners";
import "./lifted-mark.css";

export function LiftedMark({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="lifted-mark" {...CORNER.row} aria-hidden>
      {children}
    </span>
  );
}
