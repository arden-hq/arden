import { SegmentedMeter } from "@/components/ui/Meter";
import { Stack } from "@/components/layout/Layout";
import { ChartLegend } from "@/components/ui/charts/ChartLegend";
import { seriesColor } from "@/components/ui/charts/series";
import { StackedColumns } from "@/components/ui/charts/StackedColumns";
import { ChartNote } from "@/components/ui/charts/ChartNote";
import {
  dayLabel,
  gridStep,
  longDay,
  metricOf,
  share,
  type Metric,
  type Series
} from "@/features/settings/lib/usageSeries";
import { compactCount, groupedCount } from "@arden-hq/std/count";

export function CompositionBar({
  series,
  day,
  metric
}: {
  series: Series[];
  day: string;
  metric: Metric;
}): React.JSX.Element {
  const present = series
    .map((entry, index) => ({ entry, index, value: metricOf(entry.rows.get(day), metric) }))
    .filter(({ value }) => value > 0);
  const total = present.reduce((acc, { value }) => acc + value, 0);
  if (total === 0) {
    return <ChartNote>No usage recorded today.</ChartNote>;
  }
  return (
    <Stack gap="md">
      <SegmentedMeter
        label="Tokens by model"
        segments={present.map(({ entry, index, value }) => ({
          key: entry.key,
          value,
          color: seriesColor(index),
          title: `${entry.label}, ${groupedCount(value)} tokens`
        }))}
      />
      <ChartLegend
        entries={present.map(({ entry, index, value }) => ({
          key: entry.key,
          label: entry.label,
          color: seriesColor(index),
          value: compactCount(value),
          share: share(value, total)
        }))}
      />
    </Stack>
  );
}

export function StackedChart({
  series,
  days,
  metric,
  focusDay,
  pickedKey,
  onToggleFocus
}: {
  series: Series[];
  days: string[];
  metric: Metric;
  focusDay: string | null;
  pickedKey: string | null;
  onToggleFocus: (day: string) => void;
}): React.JSX.Element {
  return (
    <StackedColumns
      label="Stacked daily token usage"
      columns={days.map((day) => ({
        key: day,
        axisLabel: dayLabel(day),
        tipTitle: longDay(day),
        focusLabel: `Focus ${longDay(day)}`,
        parts: series
          .map((entry, index) => ({
            key: entry.key,
            label: entry.label,
            color: seriesColor(index),
            value: metricOf(entry.rows.get(day), metric)
          }))
          .filter((part) => part.value > 0)
      }))}
      gridStep={gridStep}
      focusKey={focusDay}
      pickedKey={pickedKey}
      format={compactCount}
      onToggleFocus={onToggleFocus}
    />
  );
}
