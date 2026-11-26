import { type AxisAlign, PLACEMENT } from "@/lib/dom/placement";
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
  return {
    className: "layout-stack",
    "data-gap": gap,
    "data-row": row || undefined,
    "data-nowrap": (row && nowrap) || undefined,
    "data-align": row && align === PLACEMENT.start ? "start" : undefined,
    "data-centered": (!row && centered) || undefined,
    "data-end": end || undefined,
    "data-spread": (row && spread) || undefined,
    "data-baseline": (row && baseline) || undefined,
    "data-fill": fill || undefined,
    "data-push": push || undefined
  };
}
