import type { ReactElement } from "react";
import { ChartHit } from "@/components/ui/charts/ChartHit";
import { ChartTip } from "@/components/ui/charts/ChartTip";
import { useChartHover } from "@/components/ui/charts/useChartHover";
import "@/components/layout/mini-chart.css";

export interface MiniChartPoint {
  readonly label: string;
  readonly value: string;
  readonly number: number;
}

const tipRows = (point: MiniChartPoint | undefined) =>
  point === undefined
    ? []
    : [{ key: "value", label: point.label, value: point.value, amount: point.number }];

export function MiniBars({
  points,
  peak
}: {
  readonly points: readonly MiniChartPoint[];
  readonly peak: number;
}): ReactElement {
  const hover = useChartHover();
  const active = points[Number(hover.active?.key)];
  return (
    <>
      <div className="mini-chart mini-chart--bar" data-active={active !== undefined || undefined}>
        {points.map((point, index) => (
          <ChartHit
            key={`${point.label}:${index}`}
            as="div"
            className="mini-chart__col"
            hover={hover}
            hitKey={String(index)}
            label={`${point.label}, ${point.value}`}
          >
            <div className="mini-chart__slot">
              <div
                className="mini-chart__bar"
                style={{ blockSize: `${(point.number / peak) * 100}%` }}
              />
            </div>
            <span className="mini-chart__label">{point.label}</span>
          </ChartHit>
        ))}
      </div>
      <ChartTip hover={hover} rows={tipRows(active)} />
    </>
  );
}

export function MiniLine({
  points,
  peak
}: {
  readonly points: readonly MiniChartPoint[];
  readonly peak: number;
}): ReactElement {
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
      <div className="mini-chart mini-chart--line">
        <div className="mini-chart__plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <path className="mini-chart__area" d={`${path} L100,100 L0,100 Z`} />
            <path className="mini-chart__line" d={path} />
          </svg>
          {points.map((point, index) => (
            <ChartHit
              key={`${point.label}:${index}`}
              as="div"
              className="mini-chart__hit"
              hover={hover}
              hitKey={String(index)}
              label={`${point.label}, ${point.value}`}
              style={{
                "--x": `${coords[index]?.x ?? 0}%`,
                "--y": `${coords[index]?.y ?? 0}%`
              }}
            >
              <span className="mini-chart__mark" />
            </ChartHit>
          ))}
        </div>
        <div className="mini-chart__axis">
          {points.map((point, index) => (
            <span key={`${point.label}:${index}`} className="mini-chart__label">
              {point.label}
            </span>
          ))}
        </div>
      </div>
      <ChartTip hover={hover} rows={tipRows(active)} />
    </>
  );
}
