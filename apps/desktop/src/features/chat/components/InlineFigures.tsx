import { memo } from "react";
import { ChartHit } from "@/components/ui/charts/ChartHit";
import { ChartTip } from "@/components/ui/charts/ChartTip";
import { useChartHover } from "@/components/ui/charts/useChartHover";
import "@/features/chat/components/inline-figures.css";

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
    <div className="inline-summary">
      {rows.map((row, index) => (
        <div key={`${row.label}:${index}`} className="inline-summary__cell">
          <div className="inline-summary__label">{row.label}</div>
          <div className="inline-summary__value">{row.value}</div>
        </div>
      ))}
    </div>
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
    <LineChart points={points} peak={peak} />
  ) : (
    <BarChart points={points} peak={peak} />
  );
});

interface Point extends FigureRow {
  readonly number: number;
}

const tipRows = (point: Point | undefined) =>
  point === undefined
    ? []
    : [{ key: "value", label: point.label, value: point.value, amount: point.number }];

function BarChart({ points, peak }: { readonly points: readonly Point[]; readonly peak: number }) {
  const hover = useChartHover();
  const active = points[Number(hover.active?.key)];
  return (
    <>
      <div
        className="inline-chart inline-chart--bar"
        data-active={active !== undefined || undefined}
      >
        {points.map((point, index) => (
          <ChartHit
            key={`${point.label}:${index}`}
            as="div"
            className="inline-chart__col"
            hover={hover}
            hitKey={String(index)}
            label={`${point.label}, ${point.value}`}
          >
            <div className="inline-chart__slot">
              <div
                className="inline-chart__bar"
                style={{ blockSize: `${(point.number / peak) * 100}%` }}
              />
            </div>
            <span className="inline-chart__label">{point.label}</span>
          </ChartHit>
        ))}
      </div>
      <ChartTip hover={hover} rows={tipRows(active)} />
    </>
  );
}

function LineChart({ points, peak }: { readonly points: readonly Point[]; readonly peak: number }) {
  const hover = useChartHover();
  const active = points[Number(hover.active?.key)];
  const coords = points.map((point, index) => ({
    x: (index / (points.length - 1)) * 100,
    y: 100 - (point.number / peak) * 100
  }));
  const path = coords
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(" ");
  return (
    <>
      <div className="inline-chart inline-chart--line">
        <div className="inline-chart__plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <path className="inline-chart__area" d={`${path} L100,100 L0,100 Z`} />
            <path className="inline-chart__line" d={path} />
          </svg>
          {points.map((point, index) => (
            <ChartHit
              key={`${point.label}:${index}`}
              as="div"
              className="inline-chart__hit"
              hover={hover}
              hitKey={String(index)}
              label={`${point.label}, ${point.value}`}
              style={{
                "--x": `${coords[index]?.x ?? 0}%`,
                "--y": `${coords[index]?.y ?? 0}%`
              }}
            >
              <span className="inline-chart__dot" />
            </ChartHit>
          ))}
        </div>
        <div className="inline-chart__axis">
          {points.map((point, index) => (
            <span key={`${point.label}:${index}`} className="inline-chart__label">
              {point.label}
            </span>
          ))}
        </div>
      </div>
      <ChartTip hover={hover} rows={tipRows(active)} />
    </>
  );
}
