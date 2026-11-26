import type { PlotData } from "@arden-hq/answer-ui";

export const PLOT_DATA_KIND = { invalid: "invalid", plot: "plot" } as const satisfies Record<
  string,
  PlotData["kind"]
>;
