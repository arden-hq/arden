import type { ReactNode } from "react";

export function ChartNote({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="text-muted type-meta">{children}</div>;
}
