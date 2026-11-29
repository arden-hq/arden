import type { ReactNode } from "react";

export function TaskState({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="px-4 py-3">{children}</div>;
}
