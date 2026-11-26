import type { stackAttributes } from "@/components/layout/stackAttributes";

export const CHART_PART = {
  legend: "legend",
  series: "series",
  key: "key",
  tip: "tip",
  tipRows: "tip-rows",
  tipLines: "tip-lines",
  tipRow: "tip-row",
  tipTotal: "tip-total",
  plotBody: "plot-body",
  plotColumn: "plot-column"
} as const;
export type ChartPart = (typeof CHART_PART)[keyof typeof CHART_PART];

export function chartPartAttributes({
  part,
  stack,
  hairlines
}: {
  part: ChartPart;
  stack: typeof stackAttributes;
  hairlines: string;
}): ReturnType<typeof stackAttributes> {
  const layout = (() => {
    switch (part) {
      case CHART_PART.legend:
        return stack({ row: true, gap: "md" });
      case CHART_PART.series:
        return stack({ row: true });
      case CHART_PART.key:
      case CHART_PART.plotBody:
        return stack({ row: true, nowrap: true });
      case CHART_PART.tip:
      case CHART_PART.tipRows:
      case CHART_PART.tipLines:
        return stack({ gap: "xs" });
      case CHART_PART.tipRow:
      case CHART_PART.tipTotal:
        return stack({ row: true, nowrap: true, gap: "md" });
      case CHART_PART.plotColumn:
        return stack();
    }
  })();
  const className = (() => {
    switch (part) {
      case CHART_PART.legend:
        return "chart-legend";
      case CHART_PART.series:
        return "chart-legend__series";
      case CHART_PART.key:
        return "chart-key";
      case CHART_PART.tip:
        return "chart-tip__body";
      case CHART_PART.tipRows:
        return `chart-tip__rows ${hairlines}`;
      case CHART_PART.tipLines:
        return "";
      case CHART_PART.tipRow:
        return "chart-tip__row";
      case CHART_PART.tipTotal:
        return "chart-tip__row chart-tip__total";
      case CHART_PART.plotBody:
        return "chart-plot__body";
      case CHART_PART.plotColumn:
        return "chart-plot__column";
    }
  })();
  return { ...layout, className: `${layout.className} ${className}`.trim() };
}

export function chartTipShellAttributes(): {
  className: string;
  "data-popover-inset": "default";
} {
  return {
    className: "chart-tip surface-panel surface-popover",
    "data-popover-inset": "default"
  };
}
