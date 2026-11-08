import type { stackAttributes } from "@/components/layout/stackAttributes";

export type ChartPart =
  | "legend"
  | "series"
  | "key"
  | "tip"
  | "tip-rows"
  | "tip-lines"
  | "tip-row"
  | "tip-total"
  | "plot-body"
  | "plot-column";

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
      case "legend":
        return stack({ row: true, gap: "md" });
      case "series":
        return stack({ row: true });
      case "key":
      case "plot-body":
        return stack({ row: true, nowrap: true });
      case "tip":
      case "tip-rows":
      case "tip-lines":
        return stack({ gap: "xs" });
      case "tip-row":
      case "tip-total":
        return stack({ row: true, nowrap: true, gap: "md" });
      case "plot-column":
        return stack();
    }
  })();
  const className = (() => {
    switch (part) {
      case "legend":
        return "chart-legend";
      case "series":
        return "chart-legend__series";
      case "key":
        return "chart-key";
      case "tip":
        return "chart-tip__body";
      case "tip-rows":
        return `chart-tip__rows ${hairlines}`;
      case "tip-lines":
        return "";
      case "tip-row":
        return "chart-tip__row";
      case "tip-total":
        return "chart-tip__row chart-tip__total";
      case "plot-body":
        return "chart-plot__body";
      case "plot-column":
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
