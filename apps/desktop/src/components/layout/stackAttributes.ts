import clsx from "clsx";
import { type AxisAlign } from "@/lib/dom/placement";

export interface StackLayout {
  gap?: "hair" | "xs" | "snug" | "sm" | "md" | "lg" | "view" | "section" | undefined;
  row?: boolean | undefined;
  nowrap?: boolean | undefined;
  align?: AxisAlign | undefined;
  centered?: boolean | undefined;
  end?: boolean | undefined;
  spread?: boolean | undefined;
  baseline?: boolean | undefined;
  fill?: boolean | undefined;
  push?: boolean | undefined;
}

const GAP_CLASS: Record<NonNullable<StackLayout["gap"]>, string> = {
  hair: "gap-0.5",
  xs: "gap-1",
  snug: "gap-1.5",
  sm: "gap-2",
  md: "gap-3",
  lg: "gap-4",
  view: "gap-7.5",
  section: "gap-[var(--section-gap)]"
};

export function stackAttributes({
  gap = "sm",
  row = false,
  nowrap = false,
  align = "center",
  centered = false,
  end = false,
  spread = false,
  baseline = false,
  fill = false,
  push = false
}: StackLayout = {}): {
  className: string;
  "data-gap": NonNullable<StackLayout["gap"]>;
  "data-row": true | undefined;
  "data-nowrap": true | undefined;
  "data-align": "start" | undefined;
  "data-centered": true | undefined;
  "data-end": true | undefined;
  "data-spread": true | undefined;
  "data-baseline": true | undefined;
  "data-fill": true | undefined;
  "data-push": true | undefined;
} {
  let rowAlign = "items-center";
  if (baseline) rowAlign = "items-baseline";
  else if (align === "start") rowAlign = "items-start";
  return {
    className: clsx(
      "layout-stack flex min-w-0",
      GAP_CLASS[gap],
      row ? "flex-row" : "flex-col",
      row && (nowrap ? "flex-nowrap" : "flex-wrap"),
      row && rowAlign,
      !row && centered && "items-center text-center",
      !row && end && "items-end text-right",
      row && end && "items-center justify-end",
      row && spread && "justify-between",
      push && "shrink-0",
      fill && "self-stretch"
    ),
    "data-gap": gap,
    "data-row": row || undefined,
    "data-nowrap": (row && nowrap) || undefined,
    "data-align": row && align === "start" ? "start" : undefined,
    "data-centered": (!row && centered) || undefined,
    "data-end": end || undefined,
    "data-spread": (row && spread) || undefined,
    "data-baseline": (row && baseline) || undefined,
    "data-fill": fill || undefined,
    "data-push": push || undefined
  };
}
