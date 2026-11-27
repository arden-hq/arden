import { useCallback, useState, type SyntheticEvent } from "react";
import type { stackAttributes } from "@/components/layout/stackAttributes";

export interface ChartHover {
  readonly active: { readonly key: string; readonly rect: DOMRect } | null;
  readonly clear: () => void;
  readonly bind: (key: string) => {
    onPointerEnter: (event: SyntheticEvent<Element>) => void;
    onFocus: (event: SyntheticEvent<Element>) => void;
    onPointerLeave: () => void;
    onBlur: () => void;
  };
}

export function useChartHover(): ChartHover {
  const [active, setActive] = useState<{ readonly key: string; readonly rect: DOMRect } | null>(
    null
  );
  const clear = useCallback(() => setActive(null), []);
  const bind = useCallback(
    (key: string) => {
      const enter = (event: SyntheticEvent<Element>) =>
        setActive({ key, rect: event.currentTarget.getBoundingClientRect() });
      return { onPointerEnter: enter, onFocus: enter, onPointerLeave: clear, onBlur: clear };
    },
    [clear]
  );
  return { active, clear, bind };
}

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

const PART_SPECS: Record<
  ChartPart,
  { readonly stack: Parameters<typeof stackAttributes>[0]; readonly className: string }
> = {
  legend: { stack: { row: true, gap: "md" }, className: "chart-legend" },
  series: { stack: { row: true }, className: "chart-legend__series" },
  key: { stack: { row: true, nowrap: true }, className: "chart-key" },
  tip: { stack: { gap: "xs" }, className: "chart-tip__body" },
  "tip-rows": { stack: { gap: "xs" }, className: "chart-tip__rows" },
  "tip-lines": { stack: { gap: "xs" }, className: "" },
  "tip-row": { stack: { row: true, nowrap: true, gap: "md" }, className: "chart-tip__row" },
  "tip-total": {
    stack: { row: true, nowrap: true, gap: "md" },
    className: "chart-tip__row chart-tip__total"
  },
  "plot-body": { stack: { row: true, nowrap: true }, className: "chart-plot__body" },
  "plot-column": { stack: {}, className: "chart-plot__column" }
};

export function chartPartAttributes({
  part,
  stack,
  hairlines
}: {
  part: ChartPart;
  stack: typeof stackAttributes;
  hairlines: string;
}): ReturnType<typeof stackAttributes> {
  const spec = PART_SPECS[part];
  const layout = stack(spec.stack);
  const extra = part === CHART_PART.tipRows ? `${spec.className} ${hairlines}` : spec.className;
  return { ...layout, className: `${layout.className} ${extra}`.trim() };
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
