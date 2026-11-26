import type { ReactNode } from "react";
import "./task-state.css";

export function TaskState({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="task-state">{children}</div>;
}
