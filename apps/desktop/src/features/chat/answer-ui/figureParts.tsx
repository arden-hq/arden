import { Button } from "@/components/ui/Button";
import "@/components/layout/table-layout.css";
import { useRef, useState } from "react";
import { useIsStreaming, type ComponentRenderer } from "@openuidev/react-lang";
import { AnimatePresence, motion } from "motion/react";
import type { Format, PartProps } from "@arden-hq/answer-ui";
import { LinePlot } from "@/components/ui/charts/LinePlot";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { BlockHeader } from "@/features/chat/answer-ui/blockHeader";
import { Figure, Glyph } from "@/features/chat/answer-ui/partKit";
import { asNumber, useRowKeys, useRowMotion } from "@/features/chat/answer-ui/rows";
import { isLongCell, isWholeToken } from "@/lib/table/longCell";
import {
  sortedRowOrder,
  type SortDirection,
  SORT_DIRECTION
} from "@/features/chat/answer-ui/tableSort";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { FORMAT } from "@/lib/protocolValues/answer-ui-format";
import { BAR_CHART_HIGHLIGHT } from "@/lib/protocolValues/answer-ui-parts";

export const HeaderPart: ComponentRenderer<PartProps<"Header">> = ({ props }) => (
  <BlockHeader title={props.title} subtitle={props.subtitle} />
);

export const MetricPart: ComponentRenderer<PartProps<"Metric">> = ({ props }) => (
  <div className="inline-summary__cell au-metric">
    <div className="inline-summary__label">{props.label}</div>
    <div className="inline-summary__value">
      <Figure value={props.value} format={props.format ?? "number"} />
    </div>
    {props.hint ? <div className="au-metric__hint">{props.hint}</div> : null}
  </div>
);

export const SummaryPart: ComponentRenderer<PartProps<"Summary">> = ({ props, renderNode }) => (
  <div className="inline-summary au-summary">{renderNode(props.metrics)}</div>
);

export const BarChartPart: ComponentRenderer<PartProps<"BarChart">> = ({ props }) => {
  const values = props.values.map(asNumber);
  const mark =
    props.highlight === BAR_CHART_HIGHLIGHT.max ? Math.max(...values) : Math.min(...values);
  const keys = useRowKeys(props.labels);
  const rowMotion = useRowMotion(keys);
  const peak = Math.max(...values, 0) || 1;
  return (
    <div className="au-bars-panel">
      <div className="au-bars">
        <AnimatePresence key={rowMotion.presence} initial={false}>
          {props.labels.map((label, i) => {
            const v = values[i] ?? 0;
            return (
              <motion.div key={keys[i]} className="au-bars__row" {...rowMotion.row}>
                <span className="au-bars__label">{label}</span>
                <span className="au-bars__track">
                  <span
                    className="au-bars__bar"
                    style={{ inlineSize: `${Math.max(0.5, (v / peak) * 100)}%` }}
                    data-top={v === mark ? "" : undefined}
                  />
                </span>
                <span className="au-bars__value">
                  <Figure value={v} format={props.format ?? "number"} />
                </span>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
};

const NUMERIC = /^[\s$€£¥−+-]*\d[\d,.\s]*(%|[a-z ]{0,6})?$/i;
const isNumericCol = (cells: readonly unknown[], format: Format | undefined) =>
  (format !== undefined && format !== FORMAT.text) ||
  (cells.length > 0 && cells.every((c) => typeof c === "number" || NUMERIC.test(String(c))));

interface TableSort {
  readonly column: number;
  readonly direction: SortDirection;
}

const nextSort = (current: TableSort | undefined, column: number): TableSort | undefined => {
  if (current?.column !== column) return { column, direction: "ascending" };
  return current.direction === SORT_DIRECTION.ascending
    ? { column, direction: "descending" }
    : undefined;
};

function useLockedColumns(labels: readonly string[], rows: string) {
  const grid = useRef<HTMLDivElement>(null);
  const streaming = useIsStreaming();
  const shape = labels.join("\u0000");
  const count = labels.length;
  const held = useRef<{ readonly shape: string; readonly widths: readonly number[] } | undefined>(
    undefined
  );
  useAfterLayout(() => {
    const node = grid.current;
    if (node === null) return;
    const track = (widths: readonly number[]) =>
      widths.map((width) => `minmax(min-content, ${width}fr)`).join(" ");
    if (held.current?.shape !== shape) {
      held.current = undefined;
      node.style.gridTemplateColumns = Array.from({ length: count }, () => "auto").join(" ");
    } else {
      node.style.gridTemplateColumns = track(held.current.widths);
    }
    const first = node.firstElementChild;
    if (streaming || first === null) return;
    const widths = Array.from(first.children, (cell) => cell.getBoundingClientRect().width);
    if (widths.length !== count || widths.some((width) => width <= 0)) return;
    const before = held.current?.widths;
    if (before?.every((width, i) => Math.abs(width - (widths[i] ?? 0)) < 1)) return;
    held.current = { shape, widths };
    node.style.gridTemplateColumns = track(widths);
  }, [shape, count, streaming, rows]);
  return grid;
}

export const TablePart: ComponentRenderer<PartProps<"Table">> = ({ props }) => {
  const cols = props.columns.map((c) => c.props);
  const rows = Math.max(0, ...cols.map((c) => c.cells.length));
  const rowNames = cols[0]?.label === "";
  const numeric = cols.map((c, i) => !(rowNames && i === 0) && isNumericCol(c.cells, c.format));
  const [sort, setSort] = useState<TableSort | undefined>(undefined);
  const sortedBy = sort === undefined ? undefined : cols[sort.column];
  const order =
    sort === undefined || sortedBy === undefined
      ? Array.from({ length: rows }, (_, r) => r)
      : sortedRowOrder(
          Array.from({ length: rows }, (_, r) => sortedBy.cells[r]),
          sort.direction
        );
  const keys = useRowKeys(order.map((r) => cols[0]?.cells[r]));
  const rowMotion = useRowMotion(keys);
  const head = cols.some((c) => c.label !== "");
  const sortable = rows > 1;
  const grid = useLockedColumns(
    cols.map((c) => c.label),
    keys.join("\u0000")
  );
  return (
    <div className="au-table" role="table">
      <EdgeScroll horizontal>
        <div ref={grid} className="au-table__grid">
          {head ? (
            <div className="au-table__row au-table__row--head" role="row">
              {cols.map((c, i) => {
                const direction = sort?.column === i ? sort.direction : undefined;
                return (
                  <span
                    key={i}
                    role="columnheader"
                    aria-sort={sortable && c.label !== "" ? (direction ?? "none") : undefined}
                    className="au-table__cell"
                    data-hl={c.highlight ? "" : undefined}
                    data-num={numeric[i] ? "" : undefined}
                    data-whole={isWholeToken(c.label) ? "" : undefined}
                  >
                    {sortable && c.label !== "" ? (
                      <Button
                        variant="bare"
                        className="au-table__sort"
                        onClick={() => setSort((current) => nextSort(current, i))}
                      >
                        {numeric[i] ? null : c.label}
                        <span className="au-table__arrow" aria-hidden>
                          {direction === SORT_DIRECTION.descending ? "↓" : "↑"}
                        </span>
                        {numeric[i] ? c.label : null}
                      </Button>
                    ) : (
                      c.label
                    )}
                  </span>
                );
              })}
            </div>
          ) : null}
          <AnimatePresence key={rowMotion.presence} initial={false}>
            {order.map((r, position) => (
              <motion.div
                key={keys[position]}
                className="au-table__row"
                role="row"
                {...rowMotion.row}
              >
                {cols.map((c, i) =>
                  rowNames && i === 0 ? (
                    <span key={i} role="rowheader" className="au-table__cell au-table__cell--name">
                      {String(c.cells[r] ?? "")}
                    </span>
                  ) : (
                    <span
                      key={i}
                      role="cell"
                      className="au-table__cell"
                      data-hl={c.highlight ? "" : undefined}
                      data-num={numeric[i] ? "" : undefined}
                      data-long={isLongCell(String(c.cells[r] ?? "")) ? "" : undefined}
                      data-whole={isWholeToken(String(c.cells[r] ?? "")) ? "" : undefined}
                    >
                      <Figure value={c.cells[r]} format={c.format ?? "text"} />
                    </span>
                  )
                )}
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </EdgeScroll>
    </div>
  );
};

export const CalloutPart: ComponentRenderer<PartProps<"Callout">> = ({ props }) => (
  <div className="au-callout" data-tone={props.tone ?? "info"}>
    <div className="au-callout__title">{props.title}</div>
    {props.text ? <div className="au-callout__text">{props.text}</div> : null}
  </div>
);

export const TilePart: ComponentRenderer<PartProps<"Tile">> = ({ props }) => (
  <div className="au-tile">
    <span className="au-tile__icon">
      <Glyph name={props.icon} />
    </span>
    <span className="au-tile__text">
      <span className="au-tile__label">{props.label}</span>
      <span className="au-tile__value">
        <Figure value={props.value} format={props.format ?? "text"} />
      </span>
    </span>
  </div>
);

export const TilesPart: ComponentRenderer<PartProps<"Tiles">> = ({ props, renderNode }) => (
  <div className="au-tiles">{renderNode(props.tiles)}</div>
);

export const StepPart: ComponentRenderer<PartProps<"Step">> = ({ props }) => (
  <li className="au-step">
    <span className="au-step__title">{props.title}</span>
    {props.body ? <span className="au-step__text">{props.body}</span> : null}
  </li>
);

export const StepsPart: ComponentRenderer<PartProps<"Steps">> = ({ props, renderNode }) => (
  <ol className="au-steps">{renderNode(props.items)}</ol>
);

const PLOT_W = 600;
const PLOT_H = 180;

export const LineChartPart: ComponentRenderer<PartProps<"LineChart">> = ({ props }) => {
  const series = props.series.map((s) => s.props);
  if (series.length === 0) return null;
  const all = series.flatMap((s) => s.values.map(asNumber));
  const lo = props.min ?? Math.min(...all);
  const hi = props.max ?? Math.max(...all);
  const n = Math.max(1, props.labels.length - 1);
  const y = (v: number) =>
    PLOT_H - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * PLOT_H;
  const path = (vals: readonly number[]) =>
    vals
      .map(
        (v, i) =>
          `${i === 0 ? "M" : "L"}${((i / n) * PLOT_W).toFixed(1)},${y(asNumber(v)).toFixed(1)}`
      )
      .join(" ");
  const ticks = [lo, (lo + hi) / 2, hi];
  return (
    <LinePlot
      names={series.map((s) => s.name)}
      width={PLOT_W}
      height={PLOT_H}
      gridY={ticks.map(y)}
      yLabels={ticks
        .slice()
        .reverse()
        .map((t) => String(Number(t.toFixed(2))))}
      paths={series.map((s) => path(s.values))}
      xTicks={props.labels.map((text, i) => ({ text, at: i / n }))}
    />
  );
};
