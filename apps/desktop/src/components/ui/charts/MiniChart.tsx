import type { ReactElement } from "react";
import clsx from "clsx";
import { ChartHit, ChartTip } from "./chartPrimitives";
import { useChartHover, type ChartHover } from "./chartLayoutRecipe";

export interface MiniChartPoint {
  readonly label: string;
  readonly value: string;
  readonly number: number;
}

const AXIS_LABEL_CLASS = "text-whisper [font:var(--type-meta)] tabular-nums";

function MiniTip({ hover, active }: { hover: ChartHover; active: MiniChartPoint | undefined }) {
  return (
    <ChartTip
      hover={hover}
      rows={
        active === undefined
          ? []
          : [{ key: "value", label: active.label, value: active.value, amount: active.number }]
      }
    />
  );
}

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
      <div className="flex gap-1 items-end h-26" data-active={active !== undefined || undefined}>
        {points.map((point, index) => (
          <ChartHit
            key={`${point.label}:${index}`}
            as="div"
            className="flex-1 min-w-0 h-full flex flex-col gap-1 items-center"
            hover={hover}
            hitKey={String(index)}
            label={`${point.label}, ${point.value}`}
          >
            <div className="w-full flex-1 min-h-0 flex items-end">
              <div
                className={clsx(
                  "w-full min-h-0.5 bg-accent rounded-t-mark rounded-b-hair relative transition-opacity duration-fast ease-out",
                  active !== undefined && hover.active?.key !== String(index) && "opacity-35"
                )}
                style={{ blockSize: `${(point.number / peak) * 100}%` }}
              />
            </div>
            <span className={AXIS_LABEL_CLASS}>{point.label}</span>
          </ChartHit>
        ))}
      </div>
      <MiniTip hover={hover} active={active} />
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
      <div>
        <div className="relative h-22">
          <svg
            className="w-full h-full block overflow-visible"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden
          >
            <path
              className="fill-[var(--accent)] opacity-12 stroke-none"
              d={`${path} L100,100 L0,100 Z`}
            />
            <path
              className="fill-none stroke-[var(--accent)] [stroke-width:1.6] [vector-effect:non-scaling-stroke] [stroke-linejoin:round] [stroke-linecap:round]"
              d={path}
            />
          </svg>
          {points.map((point, index) => (
            <ChartHit
              key={`${point.label}:${index}`}
              as="div"
              className="absolute inset-y-0 start-[var(--x)] w-[14%] -translate-x-1/2"
              hover={hover}
              hitKey={String(index)}
              label={`${point.label}, ${point.value}`}
              style={{
                "--x": `${coords[index]?.x ?? 0}%`,
                "--y": `${coords[index]?.y ?? 0}%`
              }}
            >
              <span
                className={clsx(
                  "absolute top-[var(--y)] start-1/2 size-1.75 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_6px_var(--state-hover-bg)] transition-opacity duration-fast ease-out",
                  hover.active?.key === String(index) ? "opacity-100" : "opacity-0"
                )}
              />
            </ChartHit>
          ))}
        </div>
        <div className="flex justify-between mt-1">
          {points.map((point, index) => (
            <span key={`${point.label}:${index}`} className={AXIS_LABEL_CLASS}>
              {point.label}
            </span>
          ))}
        </div>
      </div>
      <MiniTip hover={hover} active={active} />
    </>
  );
}
