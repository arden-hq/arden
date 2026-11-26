import { use } from "react";
import { useIsStreaming, type ComponentRenderer } from "@openuidev/react-lang";
import {
  formatAxis,
  formulaValue,
  plotData,
  PlotSpec,
  type Format,
  type PlotData,
  type PartProps
} from "@arden-hq/answer-ui";
import { AnswerBlockSnapContext } from "@/features/chat/answer-ui/blockHost";
import { LinePlot } from "@/components/ui/charts/LinePlot";
import { Figure } from "@/features/chat/answer-ui/partKit";
import { FORMULA_VALUE_KIND } from "@/lib/protocolValues/answer-ui-formula";
import { PLOT_DATA_KIND } from "@/lib/protocolValues/answer-ui-plot";

export const FormulaPart: ComponentRenderer<PartProps<"Formula">> = ({ props }) => {
  const value = formulaValue(props.fn, props.vars ?? {});
  return (
    <div className="inline-summary__cell au-metric">
      <div className="inline-summary__label">{props.label}</div>
      <div
        className="inline-summary__value"
        title={
          value.kind === FORMULA_VALUE_KIND.invalid ? `Can’t compute: ${value.reason}` : undefined
        }
      >
        {value.kind === FORMULA_VALUE_KIND.value ? (
          <Figure value={value.value} format={props.format ?? "number"} />
        ) : (
          "—"
        )}
      </div>
      {props.hint ? <div className="au-metric__hint">{props.hint}</div> : null}
    </div>
  );
};

const PLOT_W = 600;
const DEFAULT_HEIGHT = 180;
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 360;
const PATH_POINTS = 200;
const Y_TICKS = 4;
const X_TICKS = 5;

function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * power >= raw - 1e-12) ?? 10;
  return step * power;
}

function xTickValues(from: number, to: number, step: number | undefined): number[] {
  let size = niceStep(Math.max((to - from) / (X_TICKS - 1), step ?? 0));
  if (step !== undefined) size = Math.max(step, Math.round(size / step) * step);
  const first = Math.ceil(from / size - 1e-9) * size;
  const ticks: number[] = [];
  for (let t = first; t <= to + size * 1e-9 && ticks.length < X_TICKS; t += size) ticks.push(t);
  return ticks;
}

function yRange(values: readonly number[], min?: number, max?: number): [number, number] {
  const low = Math.min(0, ...values);
  const high = Math.max(...values);
  const lo = min ?? (low < 0 ? -niceStep(-low) : 0);
  if (max !== undefined) return [lo, max > lo ? max : lo + 1];
  const step = niceStep((high - lo) / (Y_TICKS - 1));
  return [lo, lo + step * (Y_TICKS - 1)];
}

const xLabel = (value: number) => String(Number(value.toFixed(2)));

function plotProblem(
  checked: ReturnType<typeof PlotSpec.safeParse> | undefined,
  data: PlotData | undefined
): string | undefined {
  if (checked !== undefined && !checked.success)
    return checked.error.issues[0]?.message ?? "the spec does not read";
  return data?.kind === PLOT_DATA_KIND.invalid ? data.reason : undefined;
}

export const PlotPart: ComponentRenderer<PartProps<"Plot">> = ({ props }) => {
  const streaming = useIsStreaming();
  const snap = use(AnswerBlockSnapContext);
  const checked = PlotSpec.safeParse(props.spec);
  const spec = checked.success ? checked.data : undefined;
  const data = spec === undefined || streaming ? undefined : plotData(spec);
  const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, spec?.height ?? DEFAULT_HEIGHT));
  const format: Format = spec?.format ?? "number";
  const drawn = data?.kind === PLOT_DATA_KIND.plot ? data : undefined;
  const values = drawn?.series.flatMap((s) => s.values.filter((v) => v !== undefined)) ?? [];
  const [lo, hi] = values.length > 0 ? yRange(values, spec?.min, spec?.max) : [0, 1];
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
  const xValues = drawn ? xTickValues(from, to, spec?.x.step) : [];
  const xTicks = Array.from({ length: X_TICKS }, (_, i) => xValues[i]);
  const names = spec?.series.map((s) => s.name) ?? [];
  const problem = plotProblem(streaming ? undefined : checked, data);
  return (
    <LinePlot
      names={names}
      width={PLOT_W}
      height={height}
      gridY={yTicks.map(y)}
      yLabels={yTicks
        .slice()
        .reverse()
        .map((t) => (drawn ? formatAxis(t, format) : ""))}
      paths={drawn?.series.map((s) => path(s.values)) ?? []}
      xTicks={xTicks.map((t) => ({
        text: t === undefined ? "" : xLabel(t),
        at: t === undefined ? 0 : x(t) / PLOT_W,
        hidden: t === undefined
      }))}
      title={spec?.x.label}
      snap={snap}
    >
      {problem !== undefined ? (
        <div className="au-frame__problem">This plot can’t be drawn: {problem}</div>
      ) : null}
    </LinePlot>
  );
};
