import { utcDay } from "@arden-hq/std/time";
import {
  RUN_MODEL,
  USAGE_SPACE,
  usageGroup,
  type UsageDailyCell,
  type UsageGroup
} from "@arden-hq/protocol/runs";
import { SERIES_COUNT } from "@/components/ui/charts/series";
import { modelTail } from "@/lib/models/modelNames";
import { MODEL_CALL_KIND } from "@/lib/protocolValues/runs";

export type RangeDays = 1 | 7 | 30;
const GROUP_BY = { source: "source", model: "model", kind: "kind" } as const;
export type GroupBy = (typeof GROUP_BY)[keyof typeof GROUP_BY];
const METRIC = { total: "total", uncached: "uncached", output: "output" } as const;
export type Metric = (typeof METRIC)[keyof typeof METRIC];

export interface SeriesRow {
  total: number;
  output: number;
  cacheRead: number;
  runs: number;
}

export interface Series {
  key: string;
  label: string;
  spaceId: string | null;
  rows: Map<string, SeriesRow>;
  window: SeriesRow;
}

const GROUP_LABELS: Record<UsageGroup, string> = {
  chats: "Chats",
  automations: "Automations",
  upkeep: "Upkeep",
  safety: "Safety"
};

const cellGroup = (cell: UsageDailyCell): UsageGroup => usageGroup(cell.kind, cell.origin);

export const dayLabel = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    day: "numeric",
    timeZone: "UTC"
  });

export const longDay = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC"
  });

export const windowDays = (since: string, count: number): string[] => {
  const [year = 0, month = 1, day = 1] = since.split("-").map(Number);
  return Array.from({ length: count }, (_, index) =>
    utcDay(Date.UTC(year, month - 1, day + index))
  );
};

export const metricOf = (row: SeriesRow | undefined, metric: Metric): number => {
  if (row === undefined) return 0;
  switch (metric) {
    case METRIC.output:
      return row.output;
    case METRIC.uncached:
      return row.total - row.cacheRead;
    case METRIC.total:
      return row.total;
  }
};

export const zeroRow = (): SeriesRow => ({ total: 0, output: 0, cacheRead: 0, runs: 0 });

export const share = (value: number, of: number): string => {
  if (of === 0 || value === 0) return "0%";
  const percent = Math.round((value / of) * 100);
  return percent === 0 ? "<1%" : `${percent}%`;
};

const addCell = (target: SeriesRow, cell: UsageDailyCell): void => {
  target.total += cell.total;
  target.output += cell.output;
  target.cacheRead += cell.cache_read;
  if (cell.kind === MODEL_CALL_KIND.chat) target.runs += cell.runs;
};

export const addRow = (target: SeriesRow, row: SeriesRow): SeriesRow => {
  target.total += row.total;
  target.output += row.output;
  target.cacheRead += row.cacheRead;
  target.runs += row.runs;
  return target;
};

const sourceLabel = (cell: UsageDailyCell): string => {
  switch (cell.space.kind) {
    case USAGE_SPACE.space:
      return cell.space.name;
    case USAGE_SPACE.removed:
      return "Removed space";
    case USAGE_SPACE.none:
      return GROUP_LABELS[cellGroup(cell)];
  }
};

const cellLabel = (cell: UsageDailyCell, groupBy: GroupBy): string => {
  switch (groupBy) {
    case GROUP_BY.model:
      return cell.model.kind === RUN_MODEL.model ? modelTail(cell.model.model_id) : "unknown";
    case GROUP_BY.kind:
      return GROUP_LABELS[cellGroup(cell)];
    case GROUP_BY.source:
      return sourceLabel(cell);
  }
};

const sourceKey = (cell: UsageDailyCell): string => {
  switch (cell.space.kind) {
    case USAGE_SPACE.space:
      return `space:${cell.space.space_id}`;
    case USAGE_SPACE.removed:
      return "removed-spaces";
    case USAGE_SPACE.none:
      return `group:${cellGroup(cell)}`;
  }
};

const cellKey = (cell: UsageDailyCell, groupBy: GroupBy): string => {
  switch (groupBy) {
    case GROUP_BY.model:
      return cell.model.kind === RUN_MODEL.model ? `model:${cell.model.model_id}` : "unknown-model";
    case GROUP_BY.kind:
      return `group:${cellGroup(cell)}`;
    case GROUP_BY.source:
      return sourceKey(cell);
  }
};

export const buildSeries = (cells: ReadonlyArray<UsageDailyCell>, groupBy: GroupBy): Series[] => {
  const byKey = new Map<string, Series>();
  for (const cell of cells) {
    const key = cellKey(cell, groupBy);
    const series = byKey.get(key) ?? {
      key,
      label: cellLabel(cell, groupBy),
      spaceId:
        groupBy === GROUP_BY.source && cell.space.kind === USAGE_SPACE.space
          ? cell.space.space_id
          : null,
      rows: new Map<string, SeriesRow>(),
      window: zeroRow()
    };
    const row = series.rows.get(cell.day) ?? zeroRow();
    addCell(row, cell);
    series.rows.set(cell.day, row);
    addCell(series.window, cell);
    byKey.set(key, series);
  }
  const ordered = [...byKey.values()].sort((a, b) => b.window.total - a.window.total);
  if (ordered.length <= SERIES_COUNT) return ordered;
  const kept = ordered.slice(0, SERIES_COUNT - 1);
  const other: Series = {
    key: "overflow",
    label: "Other",
    spaceId: null,
    rows: new Map(),
    window: zeroRow()
  };
  for (const series of ordered.slice(SERIES_COUNT - 1)) {
    addRow(other.window, series.window);
    for (const [day, row] of series.rows)
      other.rows.set(day, addRow(other.rows.get(day) ?? zeroRow(), row));
  }
  return [...kept, other];
};

export const gridStep = (max: number): number => {
  const power = 10 ** Math.floor(Math.log10(max));
  const ratio = max / power;
  if (ratio >= 5) return power;
  if (ratio >= 2) return power / 2;
  return power / 5;
};

export const scopedRow = (series: Series, focusDay: string | null): SeriesRow =>
  focusDay === null ? series.window : (series.rows.get(focusDay) ?? zeroRow());
