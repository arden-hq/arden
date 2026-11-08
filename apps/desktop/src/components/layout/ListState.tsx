import type { ReactElement, ReactNode } from "react";
import "./list-state.css";

export function ListState({ children }: { children: ReactNode }): ReactElement {
  return <div className="list-state">{children}</div>;
}
