import type { ReactNode } from "react";
import { Card, Stack } from "@/components/layout/Layout";
import { ChartLayout } from "./ChartLayout";
import { ChartLegend } from "@/components/ui/charts/ChartLegend";
import { seriesColor } from "@/components/ui/charts/series";
import { withCssVars } from "@/lib/dom/cssVars";
import "@/components/ui/charts/charts.css";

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
            <div className="chart-plot__ticks" style={{ blockSize: ticksHeight }}>
              {yLabels.map((text, index) => (
                <span key={index}>{text}</span>
              ))}
            </div>
            <ChartLayout part="plot-column">
              <svg
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                style={{ blockSize: height }}
                aria-hidden
              >
                {gridY.map((y, index) => (
                  <line key={index} className="chart-plot__line" x1="0" x2={width} y1={y} y2={y} />
                ))}
                {paths.map((d, index) => (
                  <path
                    key={index}
                    className="chart-plot__path"
                    style={withCssVars({ "--chart-c": seriesColor(index), d: `path("${d}")` })}
                  />
                ))}
              </svg>
              <div className="chart-plot__axis">
                {xTicks.map((tick, index) => (
                  <span
                    key={index}
                    style={{ insetInlineStart: `${tick.at * 100}%` }}
                    data-edge={edgeOf(tick.at)}
                    data-hidden={tick.hidden || undefined}
                  >
                    {tick.hidden ? "" : tick.text}
                  </span>
                ))}
              </div>
              {title ? <div className="chart-plot__title">{title}</div> : null}
            </ChartLayout>
          </ChartLayout>
          {children}
        </Stack>
      </div>
    </Card>
  );
}
