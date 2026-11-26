import type { PartProps } from "@arden-hq/answer-ui";

export const BAR_CHART_HIGHLIGHT = { max: "max", min: "min" } as const satisfies Record<
  string,
  NonNullable<PartProps<"BarChart">["highlight"]>
>;
