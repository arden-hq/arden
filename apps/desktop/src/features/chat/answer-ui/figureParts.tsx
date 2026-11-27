import { use, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  PlotSpec,
  formatAxis,
  formulaValue,
  plotData,
  type Format,
  type PartProps,
  type PlotData
} from "@arden-hq/answer-ui";
import { useIsStreaming, type ComponentRenderer } from "@openuidev/react-lang";
import { MetricGrid, MetricTile } from "@/components/layout/MetricTile";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { TableSortButton } from "@/components/ui/TableSortButton";
import { LinePlot } from "@/components/ui/charts/LinePlot";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { isLongCell, isWholeToken } from "@/lib/table/longCell";
import {
  asNumber,
  sortedRowOrder,
  useRowKeys,
  useRowMotion,
  type SortDirection
} from "./answerRuntime";
import { AnswerBlockSnapContext } from "./blockHost";
import { BlockHeader, Figure, Glyph } from "./answerParts";

export const HeaderPart: ComponentRenderer<PartProps<"Header">> = ({ props }) => (
  <BlockHeader title={props.title} subtitle={props.subtitle} />
);

export const MetricPart: ComponentRenderer<PartProps<"Metric">> = ({ props }) => (
  <MetricTile
    label={props.label}
    value={<Figure value={props.value} format={props.format ?? "number"} />}
    detail={props.hint}
  />
);

export const SummaryPart: ComponentRenderer<PartProps<"Summary">> = ({ props, renderNode }) => (
  <MetricGrid>{renderNode(props.metrics)}</MetricGrid>
);

export const BarChartPart: ComponentRenderer<PartProps<"BarChart">> = ({ props }) => {
  const values = props.values.map(asNumber);
  const mark = props.highlight === "max" ? Math.max(...values) : Math.min(...values);
  const keys = useRowKeys(props.labels);
  const rowMotion = useRowMotion(keys);
  const peak = Math.max(...values, 0) || 1;
  return (
    <div className="surface-panel px-[var(--au-inset)]" data-surface-level="2">
      <div className="grid grid-cols-[max-content_minmax(0,1fr)_max-content] gap-x-3 items-center py-[calc(var(--au-inset-block)-var(--space-2-5)/2)]">
        <AnimatePresence key={rowMotion.presence} initial={false}>
          {props.labels.map((label, i) => {
            const v = values[i] ?? 0;
            return (
              <motion.div
                key={keys[i]}
                className="grid col-span-full grid-cols-subgrid items-center"
                {...rowMotion.row}
              >
                <span className="[font:var(--type-label)] text-ink-soft py-[calc(var(--space-2-5)/2)]">
                  {label}
                </span>
                <span className="block h-2">
                  <span
                    className="block h-full rounded-tag bg-line-strong data-[top]:bg-accent transition-[inline-size,background-color] duration-[var(--motion-snap)] ease-[var(--smooth-out)]"
                    style={{ inlineSize: `${Math.max(0.5, (v / peak) * 100)}%` }}
                    data-top={v === mark ? "" : undefined}
                  />
                </span>
                <span className="[font:var(--type-meta-strong)] tabular-nums text-ink-soft text-right min-w-10 py-[calc(var(--space-2-5)/2)]">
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
const AU_TABLE_CELL =
  "max-w-96 break-words py-2 px-[var(--au-inset)] text-ink-soft transition-[background-color,color] duration-[var(--motion-snap)] ease-[var(--smooth-out)]";
const CALLOUT_TITLE_TONE: Record<string, string> = { good: "text-success", warn: "text-warning" };

interface TableSort {
  readonly column: number;
  readonly direction: SortDirection;
}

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
  const numeric = cols.map(
    (c, i) =>
      !(rowNames && i === 0) &&
      ((c.format !== undefined && c.format !== "text") ||
        (c.cells.length > 0 &&
          c.cells.every((v) => typeof v === "number" || NUMERIC.test(String(v)))))
  );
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
  const toggleSort = (column: number) =>
    setSort((current) => {
      if (current?.column !== column) return { column, direction: "ascending" };
      return current.direction === "ascending" ? { column, direction: "descending" } : undefined;
    });
  return (
    <div
      className="surface-panel overflow-hidden [font:var(--type-label)]"
      data-surface-level="2"
      role="table"
    >
      <EdgeScroll horizontal>
        <div ref={grid} className="grid">
          {head ? (
            <div className="grid col-span-full grid-cols-subgrid" role="row">
              {cols.map((c, i) => {
                const sortState = sort?.column === i ? sort.direction : "none";
                return (
                  <span
                    key={i}
                    role="columnheader"
                    aria-sort={sortable && c.label !== "" ? sortState : undefined}
                    className={`${AU_TABLE_CELL} self-end pt-2.5 pb-2 [font:var(--type-meta)] ${c.highlight ? "bg-accent-soft text-accent-ink font-semibold" : "font-medium text-muted"} ${numeric[i] ? "text-end tabular-nums" : ""} ${isWholeToken(c.label) ? "whitespace-nowrap" : ""}`}
                    data-hl={c.highlight ? "" : undefined}
                    data-num={numeric[i] ? "" : undefined}
                    data-whole={isWholeToken(c.label) ? "" : undefined}
                  >
                    {sortable && c.label !== "" ? (
                      <TableSortButton numeric={numeric[i] ?? false} onSort={() => toggleSort(i)}>
                        {c.label}
                      </TableSortButton>
                    ) : (
                      c.label
                    )}
                  </span>
                );
              })}
            </div>
          ) : null}
          <AnimatePresence key={rowMotion.presence} initial={false}>
            {order.map((r, position) => {
              const ruled = head || position > 0 ? "border-t border-line" : "";
              return (
                <motion.div
                  key={keys[position]}
                  className="grid col-span-full grid-cols-subgrid"
                  role="row"
                  {...rowMotion.row}
                >
                  {cols.map((c, i) => {
                    if (rowNames && i === 0) {
                      return (
                        <span
                          key={i}
                          role="rowheader"
                          className={`${AU_TABLE_CELL} ${ruled} text-muted`}
                        >
                          {String(c.cells[r] ?? "")}
                        </span>
                      );
                    }
                    const text = String(c.cells[r] ?? "");
                    const isNum = numeric[i] === true;
                    return (
                      <span
                        key={i}
                        role="cell"
                        className={`${AU_TABLE_CELL} ${ruled} ${c.highlight ? "bg-accent-soft text-ink font-medium" : ""} ${isNum ? "text-end tabular-nums whitespace-nowrap" : ""} ${isLongCell(text) ? "min-w-56" : ""} ${isWholeToken(text) ? "whitespace-nowrap" : ""}`}
                        data-hl={c.highlight ? "" : undefined}
                        data-num={isNum ? "" : undefined}
                        data-long={isLongCell(text) ? "" : undefined}
                        data-whole={isWholeToken(text) ? "" : undefined}
                      >
                        <Figure value={c.cells[r]} format={c.format ?? "text"} />
                      </span>
                    );
                  })}
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      </EdgeScroll>
    </div>
  );
};

export const CalloutPart: ComponentRenderer<PartProps<"Callout">> = ({ props }) => {
  const tone = props.tone ?? "info";
  return (
    <div
      className="surface-panel px-[var(--au-inset)] py-[var(--au-inset-block)]"
      data-surface-level="2"
      data-tone={tone}
    >
      <div
        className={`[font:var(--type-label)] font-semibold transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] ${CALLOUT_TITLE_TONE[tone] ?? "text-ink"}`}
      >
        {props.title}
      </div>
      {props.text ? (
        <div className="mt-0.5 [font:var(--type-meta)] text-muted">{props.text}</div>
      ) : null}
    </div>
  );
};

export const TilePart: ComponentRenderer<PartProps<"Tile">> = ({ props }) => (
  <div
    className="surface-panel px-[var(--au-inset)] py-[var(--au-inset-block)] flex items-start gap-2.5 min-w-0"
    data-surface-level="2"
  >
    <span className="flex-none grid place-items-center size-[var(--control-size-sm)] rounded-control bg-state-hover-bg text-ink-soft">
      <Glyph name={props.icon} />
    </span>
    <span className="flex flex-col min-w-0">
      <span className="[font:var(--type-meta)] text-muted">{props.label}</span>
      <span className="[font:var(--type-label)] text-ink">
        <Figure value={props.value} format={props.format ?? "text"} />
      </span>
    </span>
  </div>
);

export const TilesPart: ComponentRenderer<PartProps<"Tiles">> = ({ props, renderNode }) => (
  <div className="grid grid-cols-[repeat(auto-fit,minmax(calc(var(--space-4)*9.5),1fr))] gap-2">
    {renderNode(props.tiles)}
  </div>
);

export const StepPart: ComponentRenderer<PartProps<"Step">> = ({ props }) => (
  <li
    className="au-step relative flex flex-col min-h-[var(--control-size-sm)] justify-center"
    data-inset="step"
  >
    <span className="[font:var(--type-label)] text-ink">{props.title}</span>
    {props.body ? <span className="[font:var(--type-meta)] text-muted">{props.body}</span> : null}
  </li>
);

export const StepsPart: ComponentRenderer<PartProps<"Steps">> = ({ props, renderNode }) => (
  <ol className="au-steps flex flex-col gap-3">{renderNode(props.items)}</ol>
);

const PLOT_W = 600;
const PLOT_H = 180;
const PATH_POINTS = 200;
const Y_TICKS = 4;
const X_TICKS = 5;

export const LineChartPart: ComponentRenderer<PartProps<"LineChart">> = ({ props }) => {
  const series = props.series.map((s) => s.props);
  if (series.length === 0) return null;
  const all = series.flatMap((s) => s.values.map(asNumber));
  const lo = props.min ?? Math.min(...all);
  const hi = props.max ?? Math.max(...all);
  const n = Math.max(1, props.labels.length - 1);
  const y = (v: number) =>
    PLOT_H - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * PLOT_H;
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
      paths={series.map((s) =>
        s.values
          .map(
            (v, i) =>
              `${i === 0 ? "M" : "L"}${((i / n) * PLOT_W).toFixed(1)},${y(asNumber(v)).toFixed(1)}`
          )
          .join(" ")
      )}
      xTicks={props.labels.map((text, i) => ({ text, at: i / n }))}
    />
  );
};

export const FormulaPart: ComponentRenderer<PartProps<"Formula">> = ({ props }) => {
  const value = formulaValue(props.fn, props.vars ?? {});
  return (
    <MetricTile
      label={props.label}
      value={
        value.kind === "value" ? (
          <Figure value={value.value} format={props.format ?? "number"} />
        ) : (
          "—"
        )
      }
      valueTitle={value.kind === "invalid" ? `Can’t compute: ${value.reason}` : undefined}
      detail={props.hint}
    />
  );
};

function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * power >= raw - 1e-12) ?? 10) * power;
}

export const PlotPart: ComponentRenderer<PartProps<"Plot">> = ({ props }) => {
  const streaming = useIsStreaming();
  const snap = use(AnswerBlockSnapContext);
  const checked = PlotSpec.safeParse(props.spec);
  const spec = checked.success ? checked.data : undefined;
  const data: PlotData | undefined = spec === undefined || streaming ? undefined : plotData(spec);
  const height = Math.min(360, Math.max(120, spec?.height ?? PLOT_H));
  const format: Format = spec?.format ?? "number";
  const drawn = data?.kind === "plot" ? data : undefined;
  const values = drawn?.series.flatMap((s) => s.values.filter((v) => v !== undefined)) ?? [];
  let lo = 0;
  let hi = 1;
  if (values.length > 0) {
    const low = Math.min(0, ...values);
    const high = Math.max(...values);
    lo = spec?.min ?? (low < 0 ? -niceStep(-low) : 0);
    if (spec?.max !== undefined) hi = spec.max > lo ? spec.max : lo + 1;
    else hi = lo + niceStep((high - lo) / (Y_TICKS - 1)) * (Y_TICKS - 1);
  }
  const y = (v: number) => height - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * height;
  const from = drawn?.xs[0] ?? 0;
  const to = drawn?.xs.at(-1) ?? 1;
  const x = (v: number) => ((v - from) / (to - from || 1)) * PLOT_W;
  const path = (series: ReadonlyArray<number | undefined>) => {
    const xs = drawn?.xs ?? [];
    let last = series.find((v) => v !== undefined) ?? lo;
    const points = xs.map((xv, i) => {
      last = series[i] ?? last;
      return `${x(xv).toFixed(1)},${y(last).toFixed(1)}`;
    });
    const end = points.at(-1) ?? `0,${height}`;
    while (points.length < PATH_POINTS) points.push(end);
    return `M${points.join(" L")}`;
  };
  const yTicks = Array.from({ length: Y_TICKS }, (_, i) => lo + ((hi - lo) * i) / (Y_TICKS - 1));
  const xValues: number[] = [];
  if (drawn) {
    let size = niceStep(Math.max((to - from) / (X_TICKS - 1), spec?.x.step ?? 0));
    if (spec?.x.step !== undefined)
      size = Math.max(spec.x.step, Math.round(size / spec.x.step) * spec.x.step);
    for (
      let t = Math.ceil(from / size - 1e-9) * size;
      t <= to + size * 1e-9 && xValues.length < X_TICKS;
      t += size
    )
      xValues.push(t);
  }
  let problem: string | undefined;
  if (!streaming && !checked.success)
    problem = checked.error.issues[0]?.message ?? "the spec does not read";
  else if (data?.kind === "invalid") problem = data.reason;
  return (
    <LinePlot
      names={spec?.series.map((s) => s.name) ?? []}
      width={PLOT_W}
      height={height}
      gridY={yTicks.map(y)}
      yLabels={yTicks
        .slice()
        .reverse()
        .map((t) => (drawn ? formatAxis(t, format) : ""))}
      paths={drawn?.series.map((s) => path(s.values)) ?? []}
      xTicks={Array.from({ length: X_TICKS }, (_, i) => {
        const t = xValues[i];
        return {
          text: t === undefined ? "" : String(Number(t.toFixed(2))),
          at: t === undefined ? 0 : x(t) / PLOT_W,
          hidden: t === undefined
        };
      })}
      title={spec?.x.label}
      snap={snap}
    >
      {problem !== undefined ? (
        <div className="[font:var(--type-meta)] text-muted">
          This plot can’t be drawn: {problem}
        </div>
      ) : null}
    </LinePlot>
  );
};
