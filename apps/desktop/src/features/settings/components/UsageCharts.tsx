import { SegmentedMeter } from "@/components/ui/Meter";
import { Stack } from "@/components/layout/Layout";
import { ChartHit } from "@/components/ui/charts/ChartHit";
import { ChartLegend } from "@/components/ui/charts/ChartLegend";
import { ChartTip } from "@/components/ui/charts/ChartTip";
import { seriesColor } from "@/components/ui/charts/series";
import { useChartHover } from "@/components/ui/charts/useChartHover";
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
    return <div className="usage-foot">No usage recorded today.</div>;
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
  const WIDTH = 848;
  const HEIGHT = 236;
  const PAD_LEFT = 4;
  const PAD_RIGHT = 4;
  const PAD_TOP = 14;
  const PAD_BOTTOM = 22;
  const plotWidth = WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const slot = plotWidth / days.length;
  const barWidth = Math.min(34, slot * 0.62);

  const dayTotal = (day: string): number =>
    series.reduce((acc, entry) => acc + metricOf(entry.rows.get(day), metric), 0);
  const max = Math.max(1, ...days.map(dayTotal));
  const step = gridStep(max);
  const top = Math.ceil(max / step) * step;
  const y = (value: number): number => PAD_TOP + plotHeight - (value / top) * plotHeight;

  const gridValues = [top / 3, (top * 2) / 3, top];

  const hover = useChartHover();
  const hoveredDay = hover.active?.key ?? null;
  const labelEvery = days.length > 8 ? Math.ceil(days.length / 8) : 1;

  return (
    <div
      className="usage-chart"
      data-hover-day={hoveredDay ?? undefined}
      data-picked={pickedKey ?? undefined}
      data-focus={focusDay !== null || undefined}
    >
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="group" aria-label="Stacked daily token usage">
        {gridValues.map((value) => (
          <line
            key={value}
            className="usage-gridline"
            x1={PAD_LEFT}
            x2={WIDTH - PAD_RIGHT}
            y1={y(value)}
            y2={y(value)}
          />
        ))}
        <text x={PAD_LEFT + 2} y={y(top) - 5}>
          {compactCount(top)}
        </text>
        <line className="usage-axis" x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={y(0)} y2={y(0)} />
        {days.map((day, dayIndex) => {
          const x = PAD_LEFT + slot * dayIndex + (slot - barWidth) / 2;
          const present = series
            .map((entry, index) => ({ entry, index, value: metricOf(entry.rows.get(day), metric) }))
            .filter(({ value }) => value > 0);
          let stacked = 0;
          const marks = present.map(({ entry, index, value }, position) => {
            const yTop = y(stacked + value);
            const yBottom = y(stacked);
            stacked += value;
            const isTop = position === present.length - 1;
            const height = Math.max(1, yBottom - yTop - (isTop ? 0 : 2));
            if (!isTop) {
              return (
                <rect
                  key={entry.key}
                  data-picked={pickedKey === entry.key || undefined}
                  x={x}
                  y={yTop}
                  width={barWidth}
                  height={height}
                  fill={seriesColor(index)}
                />
              );
            }
            const radius = Math.min(4, height);
            const path =
              `M${x} ${yTop + height}V${yTop + radius}` +
              `Q${x} ${yTop} ${x + radius} ${yTop}H${x + barWidth - radius}` +
              `Q${x + barWidth} ${yTop} ${x + barWidth} ${yTop + radius}V${yTop + height}Z`;
            return (
              <path
                key={entry.key}
                data-picked={pickedKey === entry.key || undefined}
                d={path}
                fill={seriesColor(index)}
              />
            );
          });
          return (
            <ChartHit
              key={day}
              as="g"
              className="usage-col"
              hover={hover}
              hitKey={day}
              label={`Focus ${longDay(day)}`}
              pressed={focusDay === day}
              onPress={() => onToggleFocus(day)}
            >
              <rect
                className="usage-band"
                x={PAD_LEFT + slot * dayIndex + 1}
                y={PAD_TOP}
                width={slot - 2}
                height={plotHeight}
                rx={6}
              />
              {marks.length > 0 && <g className="usage-marks">{marks}</g>}
            </ChartHit>
          );
        })}
        {days.map((day, dayIndex) =>
          dayIndex === days.length - 1 ||
          (dayIndex % labelEvery === 0 && days.length - 1 - dayIndex >= labelEvery) ? (
            <text
              key={day}
              x={PAD_LEFT + slot * dayIndex + slot / 2}
              y={HEIGHT - 6}
              textAnchor="middle"
            >
              {dayLabel(day)}
            </text>
          ) : null
        )}
      </svg>
      <ChartTip
        hover={hover}
        title={hoveredDay === null ? undefined : longDay(hoveredDay)}
        rows={
          hoveredDay === null
            ? []
            : series
                .map((entry, index) => ({
                  entry,
                  index,
                  value: metricOf(entry.rows.get(hoveredDay), metric)
                }))
                .filter(({ value }) => value > 0)
                .map(({ entry, index, value }) => ({
                  key: entry.key,
                  label: entry.label,
                  color: seriesColor(index),
                  value: compactCount(value),
                  amount: value
                }))
        }
        formatTotal={compactCount}
      />
    </div>
  );
}
