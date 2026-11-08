import type { ReactNode } from "react";
import "./task-state.css";

export function TaskState({ children }: { children: ReactNode }) {
  return <div className="task-state">{children}</div>;
}
