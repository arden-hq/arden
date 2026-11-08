import "@/components/layout/chart-layout.css";
import type { ReactNode } from "react";
import { ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { stackAttributes } from "@/components/layout/stackAttributes";
import { chartPartAttributes, type ChartPart } from "./chartLayoutRecipe";

export function ChartLayout({
  part,
  steady,
  children
}: {
  part: ChartPart;
  steady?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      {...chartPartAttributes({ part, stack: stackAttributes, hairlines: ROW_LIST_HAIRLINES })}
      data-steady={steady || undefined}
    >
      {children}
    </div>
  );
}
