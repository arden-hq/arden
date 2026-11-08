export interface StackLayout {
  gap?: "xs" | "sm" | "md" | "lg" | "section" | undefined;
  row?: boolean | undefined;
  nowrap?: boolean | undefined;
  align?: "center" | "start" | undefined;
}

export function stackAttributes({
  gap = "sm",
  row = false,
  nowrap = false,
  align = "center"
}: StackLayout = {}): {
  className: string;
  "data-gap": NonNullable<StackLayout["gap"]>;
  "data-row": true | undefined;
  "data-nowrap": true | undefined;
  "data-align": "start" | undefined;
} {
  return {
    className: "layout-stack",
    "data-gap": gap,
    "data-row": row || undefined,
    "data-nowrap": (row && nowrap) || undefined,
    "data-align": row && align === "start" ? "start" : undefined
  };
}
