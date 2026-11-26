import type { ReactNode } from "react";
import { ChartLayout } from "./ChartLayout";
import { chartTipShellAttributes } from "./chartLayoutRecipe";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import type { ChartHover } from "@/components/ui/charts/useChartHover";
import "@/components/ui/charts/charts.css";

export interface ChartTipRow {
  key: string;
  label: string;
  value: string;
  amount: number;
  color?: string;
}

export function ChartTip({
  hover,
  title,
  rows,
  formatTotal = defaultTotal
}: {
  hover: ChartHover;
  title?: ReactNode;
  rows: readonly ChartTipRow[];
  formatTotal?: (amount: number) => string;
}): React.JSX.Element {
  return (
    <AnchoredPopover
      open={hover.active !== null}
      onClose={hover.clear}
      anchor={hover.active?.rect ?? EMPTY_RECT}
      side="inline"
      size="content"
      gap={6}
      passive
      instant
      leaveInstantly
      closeOnScroll
      className={chartTipShellAttributes().className}
    >
      <ChartLayout part="tip">
        {title !== undefined && <div className="chart-tip__title">{title}</div>}
        <ChartLayout part="tip-rows">
          <ChartLayout part="tip-lines">
            {rows.map((row) => (
              <ChartLayout part="tip-row" key={row.key}>
                {row.color === undefined ? (
                  row.label
                ) : (
                  <ChartKey color={row.color}>{row.label}</ChartKey>
                )}
                <b>{row.value}</b>
              </ChartLayout>
            ))}
          </ChartLayout>
          {rows.length > 1 && (
            <ChartLayout part="tip-total">
              Total
              <b>{formatTotal(rows.reduce((sum, row) => sum + row.amount, 0))}</b>
            </ChartLayout>
          )}
        </ChartLayout>
      </ChartLayout>
    </AnchoredPopover>
  );
}

const defaultTotal = (amount: number): string => String(Number(amount.toFixed(2)));

const EMPTY_RECT = new DOMRect();
