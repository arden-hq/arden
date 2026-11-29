import { memo } from "react";
import { MetricGrid, MetricTile } from "@/components/layout/MetricTile";
import { MiniBars, MiniLine } from "@/components/ui/charts/MiniChart";

const INLINE_CHART_SHAPE = { line: "line", bar: "bar" } as const;
type InlineChartShape = (typeof INLINE_CHART_SHAPE)[keyof typeof INLINE_CHART_SHAPE];

const MAX_POINTS = 24;

export interface FigureRow {
  readonly label: string;
  readonly value: string;
}

const readRows = (body: string): readonly FigureRow[] =>
  body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, MAX_POINTS)
    .flatMap((line) => {
      const cut = line.lastIndexOf("|");
      if (cut <= 0) return [];
      const label = line.slice(0, cut).trim();
      const value = line.slice(cut + 1).trim();
      return label.length > 0 && value.length > 0 ? [{ label, value }] : [];
    });

export const InlineSummary = memo(function InlineSummary({ body }: { readonly body: string }) {
  const rows = readRows(body);
  if (rows.length === 0) return null;
  return (
    <MetricGrid>
      {rows.map((row, index) => (
        <MetricTile key={`${row.label}:${index}`} label={row.label} value={row.value} />
      ))}
    </MetricGrid>
  );
});

export const InlineChart = memo(function InlineChart({ body }: { readonly body: string }) {
  const [first = "", ...rest] = body.split("\n");
  const shape: InlineChartShape =
    first.trim() === INLINE_CHART_SHAPE.line ? INLINE_CHART_SHAPE.line : INLINE_CHART_SHAPE.bar;
  const rows = readRows(rest.join("\n"));
  const points = rows
    .map((row) => ({ ...row, number: Number(row.value.replace(/[^0-9.-]/g, "")) }))
    .filter((point) => Number.isFinite(point.number));
  if (points.length < 2) return null;
  const peak = Math.max(...points.map((point) => point.number)) || 1;
  return shape === INLINE_CHART_SHAPE.line ? (
    <MiniLine points={points} peak={peak} />
  ) : (
    <MiniBars points={points} peak={peak} />
  );
});
