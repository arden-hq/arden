import type { ReactNode } from "react";
import { ChartLayout } from "./ChartLayout";
import "@/components/ui/charts/charts.css";

function ChartSwatch({ color, shape = "square" }: { color: string; shape?: ChartSwatchShape }) {
  const width = shape === CHART_SWATCH_SHAPE.line ? 12 : 9;
  const height = shape === CHART_SWATCH_SHAPE.line ? 2 : 9;
  return (
    <svg
      className="chart-swatch"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
    >
      <rect
        width={width}
        height={height}
        rx={shape === CHART_SWATCH_SHAPE.line ? 1 : 2}
        fill={color}
      />
    </svg>
  );
}

const CHART_SWATCH_SHAPE = { square: "square", line: "line" } as const;
type ChartSwatchShape = (typeof CHART_SWATCH_SHAPE)[keyof typeof CHART_SWATCH_SHAPE];

export function ChartKey({
  color,
  shape,
  children
}: {
  color: string;
  shape?: "square" | "line";
  children: ReactNode;
}): React.JSX.Element {
  return (
    <ChartLayout part="key">
      <ChartSwatch color={color} {...(shape === undefined ? {} : { shape })} />
      <span className="chart-key__label">{children}</span>
    </ChartLayout>
  );
}
