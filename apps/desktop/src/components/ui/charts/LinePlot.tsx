import type { ReactNode } from "react";
import clsx from "clsx";
import { Card, Stack } from "@/components/layout/Layout";
import { ChartLayout } from "./chartPrimitives";
import { ChartLegend } from "@/components/ui/charts/ChartLegend";
import { seriesColor } from "@/components/ui/charts/series";
import { withCssVars } from "@/lib/dom/cssVars";

export interface PlotTick {
  text: string;
  at: number;
  hidden?: boolean;
}

function edgeOf(at: number): "start" | "end" | undefined {
  if (at < 0.04) return "start";
  return at > 0.96 ? "end" : undefined;
}

export function LinePlot({
  names,
  width,
  height,
  gridY,
  yLabels,
  paths,
  xTicks,
  title,
  snap = false,
  children
}: {
  names: readonly string[];
  width: number;
  height: number;
  gridY: readonly number[];
  yLabels: readonly string[];
  paths: readonly string[];
  xTicks: readonly PlotTick[];
  title?: string | undefined;
  snap?: boolean;
  children?: ReactNode;
}): React.JSX.Element {
  const ticksHeight = `calc(${height}px + 1lh)`;
  return (
    <Card>
      <div className="chart-plot" data-snap={snap || undefined}>
        <Stack gap="sm">
          <ChartLegend
            steady
            shape="line"
            entries={names.map((name, index) => ({
              key: String(index),
              label: name,
              color: seriesColor(index)
            }))}
          />
          <ChartLayout part="plot-body">
            <div
              className="self-start flex flex-col justify-between min-w-[6ch] [translate:0_-0.5lh] text-right [font:var(--type-meta-strong)] tabular-nums text-muted"
              style={{ blockSize: ticksHeight }}
            >
              {yLabels.map((text, index) => (
                <span key={index}>{text}</span>
              ))}
            </div>
            <ChartLayout part="plot-column">
              <svg
                className="block w-full overflow-visible"
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                style={{ blockSize: height }}
                aria-hidden
              >
                {gridY.map((y, index) => (
                  <line
                    key={index}
                    className="stroke-[var(--chart-grid)] stroke-1 [vector-effect:non-scaling-stroke]"
                    x1="0"
                    x2={width}
                    y1={y}
                    y2={y}
                  />
                ))}
                {paths.map((d, index) => (
                  <path
                    key={index}
                    className={clsx(
                      "fill-none stroke-[var(--chart-c)] stroke-2 [vector-effect:non-scaling-stroke] [stroke-linejoin:round] [stroke-linecap:round]",
                      snap
                        ? "transition-none"
                        : "transition-[d] duration-fast ease-out [[data-reduce-motion=true]_&]:transition-none"
                    )}
                    style={withCssVars({ "--chart-c": seriesColor(index), d: `path("${d}")` })}
                  />
                ))}
              </svg>
              <div className="relative h-[1lh] [font:var(--type-meta-strong)] tabular-nums text-muted">
                {xTicks.map((tick, index) => (
                  <span
                    key={index}
                    className="absolute whitespace-nowrap -translate-x-1/2 data-[edge=start]:translate-x-0 data-[edge=end]:-translate-x-full data-[hidden]:invisible"
                    style={{ insetInlineStart: `${tick.at * 100}%` }}
                    data-edge={edgeOf(tick.at)}
                    data-hidden={tick.hidden || undefined}
                  >
                    {tick.hidden ? "" : tick.text}
                  </span>
                ))}
              </div>
              {title ? (
                <div className="text-center [font:var(--type-meta)] text-muted">{title}</div>
              ) : null}
            </ChartLayout>
          </ChartLayout>
          {children}
        </Stack>
      </div>
    </Card>
  );
}
