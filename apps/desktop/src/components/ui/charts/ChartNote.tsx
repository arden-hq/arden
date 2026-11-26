import type { ReactNode } from "react";
import "@/components/ui/charts/chart-note.css";

export function ChartNote({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="chart-note">{children}</div>;
}
