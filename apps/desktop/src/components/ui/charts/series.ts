export const SERIES_COUNT = 6;

export const seriesColor = (index: number): string =>
  `var(--chart-s${Math.min(Math.max(index, 0), SERIES_COUNT - 1) + 1})`;
