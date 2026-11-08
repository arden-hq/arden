import type { ReactElement, ReactNode } from "react";
import "./problem-report-layout.css";

export function ProblemReportLayout({ children }: { children: ReactNode }): ReactElement {
  return <div className="problem-sheet problem-report-layout">{children}</div>;
}
