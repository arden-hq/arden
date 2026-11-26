import { ChartHit } from "@/components/ui/charts/ChartHit";
import { ChartTip } from "@/components/ui/charts/ChartTip";
import { useChartHover } from "@/components/ui/charts/useChartHover";
import "@/components/ui/charts/stacked-columns.css";

interface StackedColumnPart {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly value: number;
}

export interface StackedColumn {
  readonly key: string;
  readonly axisLabel: string;
  readonly tipTitle: string;
  readonly focusLabel: string;
  readonly parts: readonly StackedColumnPart[];
}

const WIDTH = 848;
const HEIGHT = 236;
const PAD_LEFT = 4;
const PAD_RIGHT = 4;
const PAD_TOP = 14;
const PAD_BOTTOM = 22;
const GRID_LINES = 3;
const LABEL_LIMIT = 8;

export function StackedColumns({
  label,
  columns,
  gridStep,
  focusKey,
  pickedKey,
  format,
  onToggleFocus
}: {
  label: string;
  columns: readonly StackedColumn[];
  gridStep: (max: number) => number;
  focusKey: string | null;
  pickedKey: string | null;
  format: (value: number) => string;
  onToggleFocus: (key: string) => void;
}): React.JSX.Element {
  const plotWidth = WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const slot = plotWidth / columns.length;
  const barWidth = Math.min(34, slot * 0.62);

  const total = (column: StackedColumn): number =>
    column.parts.reduce((acc, part) => acc + part.value, 0);
  const max = Math.max(1, ...columns.map(total));
  const step = gridStep(max);
  const top = Math.ceil(max / step) * step;
  const y = (value: number): number => PAD_TOP + plotHeight - (value / top) * plotHeight;

  const gridValues = Array.from({ length: GRID_LINES }, (_, index) => (top * (index + 1)) / 3);

  const hover = useChartHover();
  const hovered = columns.find((column) => column.key === hover.active?.key);
  const labelEvery = columns.length > LABEL_LIMIT ? Math.ceil(columns.length / LABEL_LIMIT) : 1;

  return (
    <div
      className="stacked-columns"
      data-hover-day={hovered?.key}
      data-picked={pickedKey ?? undefined}
      data-focus={focusKey !== null || undefined}
    >
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="group" aria-label={label}>
        {gridValues.map((value) => (
          <line
            key={value}
            className="stacked-columns__grid"
            x1={PAD_LEFT}
            x2={WIDTH - PAD_RIGHT}
            y1={y(value)}
            y2={y(value)}
          />
        ))}
        <text x={PAD_LEFT + 2} y={y(top) - 5}>
          {format(top)}
        </text>
        <line
          className="stacked-columns__axis"
          x1={PAD_LEFT}
          x2={WIDTH - PAD_RIGHT}
          y1={y(0)}
          y2={y(0)}
        />
        {columns.map((column, columnIndex) => {
          const x = PAD_LEFT + slot * columnIndex + (slot - barWidth) / 2;
          let stacked = 0;
          const marks = column.parts.map((part, position) => {
            const yTop = y(stacked + part.value);
            const yBottom = y(stacked);
            stacked += part.value;
            const isTop = position === column.parts.length - 1;
            const height = Math.max(1, yBottom - yTop - (isTop ? 0 : 2));
            if (!isTop) {
              return (
                <rect
                  key={part.key}
                  data-picked={pickedKey === part.key || undefined}
                  x={x}
                  y={yTop}
                  width={barWidth}
                  height={height}
                  fill={part.color}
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
                key={part.key}
                data-picked={pickedKey === part.key || undefined}
                d={path}
                fill={part.color}
              />
            );
          });
          return (
            <ChartHit
              key={column.key}
              as="g"
              className="stacked-columns__col"
              hover={hover}
              hitKey={column.key}
              label={column.focusLabel}
              pressed={focusKey === column.key}
              onPress={() => onToggleFocus(column.key)}
            >
              <rect
                className="stacked-columns__band"
                x={PAD_LEFT + slot * columnIndex + 1}
                y={PAD_TOP}
                width={slot - 2}
                height={plotHeight}
                rx={6}
              />
              {marks.length > 0 && <g className="stacked-columns__marks">{marks}</g>}
            </ChartHit>
          );
        })}
        {columns.map((column, columnIndex) =>
          columnIndex === columns.length - 1 ||
          (columnIndex % labelEvery === 0 && columns.length - 1 - columnIndex >= labelEvery) ? (
            <text
              key={column.key}
              x={PAD_LEFT + slot * columnIndex + slot / 2}
              y={HEIGHT - 6}
              textAnchor="middle"
            >
              {column.axisLabel}
            </text>
          ) : null
        )}
      </svg>
      <ChartTip
        hover={hover}
        title={hovered?.tipTitle}
        rows={(hovered?.parts ?? []).map((part) => ({
          key: part.key,
          label: part.label,
          color: part.color,
          value: format(part.value),
          amount: part.value
        }))}
        formatTotal={format}
      />
    </div>
  );
}
