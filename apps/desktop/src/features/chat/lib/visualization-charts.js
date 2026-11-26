const CHART_KIND = Object.freeze({
  bar: "bar",
  hbar: "hbar",
  line: "line",
  area: "area",
  scatter: "scatter",
  timeline: "timeline",
  histogram: "histogram",
  heatmap: "heatmap"
});
const CHART_AXIS = Object.freeze({ x: "x", y: "y" });
const SVG_NS = "http://www.w3.org/2000/svg";

const SERIES_COLORS = Array.from({ length: 6 }, (_, index) => `var(--viz-series-${index + 1})`);

const chartStates = new WeakMap();

let notifySize = () => {};

function chart(target, input) {
  const host = typeof target === "string" ? document.getElementById(target) : target;
  if (!(host instanceof HTMLElement) || input == null) return;
  const specification = fromRows(input);
  const previous = chartStates.get(host);
  previous?.observer.disconnect();
  const state = { hidden: previous?.hidden ?? new Set(), observer: null };
  const draw = () => drawChart(host, specification, state);
  state.observer = new ResizeObserver(draw);
  chartStates.set(host, state);
  state.observer.observe(host);
  draw();
  if (previous === undefined)
    void document.fonts?.ready.then(() => {
      if (chartStates.get(host) === state) draw();
    });
}

function drawChart(host, specification, state, measuredLeft) {
  pruneTooltips(host);
  const own = {
    [CHART_KIND.timeline]: drawTimeline,
    [CHART_KIND.histogram]: drawHistogram,
    [CHART_KIND.heatmap]: drawHeatmap
  }[specification.kind];
  if (own !== undefined) {
    own(host, specification);
    return;
  }
  const kind = [
    CHART_KIND.bar,
    CHART_KIND.hbar,
    CHART_KIND.line,
    CHART_KIND.area,
    CHART_KIND.scatter
  ].includes(specification.kind)
    ? specification.kind
    : CHART_KIND.bar;
  const series = normalizeSeries(specification.series, kind);
  const visible = series.filter((_, index) => !state.hidden.has(index));
  if (visible.length === 0 || visible.every((item) => item.values.length === 0)) {
    const empty = Object.assign(document.createElement("p"), {
      textContent: "No data in the visible series."
    });
    empty.setAttribute("role", "status");
    const children = [empty];
    if (series.length > 1)
      children.push(chartLegend(series, state, () => drawChart(host, specification, state)));
    host.replaceChildren(...children);
    notifySize();
    return;
  }
  host.classList.add("chart");
  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const rows =
    specification.stacked === true
      ? Math.max(...visible.map((item) => item.values.length))
      : visible.reduce((total, item) => total + item.values.length, 0);
  const height =
    kind === CHART_KIND.hbar
      ? Math.max(180, rows * 25 + 44)
      : Math.max(190, Number(specification.height) || 230);
  const svg = svgElement("svg", {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": specification.title || "Chart"
  });
  svg.append(svgElement("title", {}, specification.title || "Chart"));
  const margins = {
    top: 12,
    right: 14,
    bottom: specification.xLabel ? 48 : 34,
    left:
      kind === CHART_KIND.hbar
        ? Math.min(180, Math.max(72, width * 0.3))
        : Math.max(measuredLeft ?? 0, yLabelMargin(specification))
  };
  const frame = {
    x: margins.left,
    y: margins.top,
    width: Math.max(40, width - margins.left - margins.right),
    height: Math.max(40, height - margins.top - margins.bottom)
  };
  if (kind === CHART_KIND.scatter) drawScatter(svg, frame, visible, specification);
  else if (kind === CHART_KIND.hbar) drawHorizontalBars(svg, frame, visible, specification);
  else drawCartesian(svg, frame, visible, specification, kind);
  const children = [svg];
  if (series.length > 1)
    children.push(chartLegend(series, state, () => drawChart(host, specification, state)));
  host.replaceChildren(...children);
  if (kind !== CHART_KIND.hbar && measuredLeft === undefined) {
    const widest = Math.max(
      0,
      ...[...svg.querySelectorAll(".chart-axis[data-axis='y']")].map((tick) =>
        tick.getComputedTextLength()
      )
    );
    const needed = Math.ceil(widest + 7 + (specification.yLabel ? 26 : 6));
    if (needed > margins.left) {
      drawChart(host, specification, state, Math.min(needed, Math.round(width * 0.4)));
      return;
    }
  }
  notifySize();
}

function yLabelMargin(specification) {
  return specification.yLabel ? 62 : 48;
}

function normalizeSeries(rawSeries, kind) {
  if (!Array.isArray(rawSeries)) return [];
  return rawSeries.slice(0, SERIES_COLORS.length).map((raw, index) => {
    const values = [raw?.values, raw?.data].find(Array.isArray) ?? [];
    if (kind === CHART_KIND.scatter) {
      return {
        name: typeof raw?.name === "string" ? raw.name : `Series ${index + 1}`,
        color: SERIES_COLORS[index % SERIES_COLORS.length],
        values: values.flatMap((point, pointIndex) => {
          const x = Number(point?.x);
          const y = Number(point?.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
          return [{ x, y, label: String(point?.label ?? pointIndex + 1) }];
        })
      };
    }
    return {
      name: typeof raw?.name === "string" ? raw.name : `Series ${index + 1}`,
      color: SERIES_COLORS[index % SERIES_COLORS.length],
      values: values
        .map((value) => (value == null || value === "" ? null : Number(value)))
        .map((value) => (Number.isFinite(value) ? value : null))
    };
  });
}

function chartLegend(series, state, redraw) {
  const legend = chartPart("legend");
  series.forEach((item, index) => {
    const button = chartPart("series", "button");
    button.type = "button";
    button.setAttribute("aria-pressed", String(!state.hidden.has(index)));
    button.append(chartKey(item.color, item.name));
    button.addEventListener("click", () => {
      if (state.hidden.has(index)) state.hidden.delete(index);
      else if (series.length - state.hidden.size > 1) state.hidden.add(index);
      redraw();
    });
    legend.append(button);
  });
  return legend;
}

function fromRows(specification) {
  if (!Array.isArray(specification.data)) return specification;
  const rows = specification.data.filter((row) => row !== null && typeof row === "object");
  const { kind, x, group } = specification;
  const unique = (field) => [...new Set(rows.map((row) => String(row[field])))];
  const fields = Array.isArray(specification.y) ? specification.y : [specification.y];
  const y = specification.y == null ? undefined : fields;
  if (kind === CHART_KIND.timeline) return { ...specification, items: rows };
  if (kind === CHART_KIND.histogram) return { ...specification, values: rows.map((row) => row[x]) };
  if (kind === CHART_KIND.heatmap) {
    const columns = unique(x);
    const names = unique(fields[0]);
    const values = names.map(() => columns.map(() => null));
    for (const row of rows) {
      values[names.indexOf(String(row[fields[0]]))][columns.indexOf(String(row[x]))] =
        row[specification.value];
    }
    return { ...specification, rows: names, columns, values };
  }
  if (kind === CHART_KIND.scatter) {
    const names = group === undefined ? [y?.[0] ?? "Values"] : unique(group);
    return {
      ...specification,
      series: names.map((name) => ({
        name,
        values: rows
          .filter((row) => group === undefined || String(row[group]) === name)
          .map((row) => ({ x: row[x], y: row[y?.[0]], label: row[specification.label] }))
      }))
    };
  }
  if (group !== undefined) {
    const labels = unique(x);
    return {
      ...specification,
      labels,
      series: unique(group).map((name) => {
        const values = labels.map(() => null);
        for (const row of rows) {
          if (String(row[group]) === name) values[labels.indexOf(String(row[x]))] = row[y?.[0]];
        }
        return { name, values };
      })
    };
  }
  const keys = y ?? Object.keys(rows[0] ?? {}).filter((key) => key !== x);
  return {
    ...specification,
    labels: rows.map((row) => String(row[x])),
    series: keys.map((key) => ({ name: key, values: rows.map((row) => row[key] ?? null) }))
  };
}
