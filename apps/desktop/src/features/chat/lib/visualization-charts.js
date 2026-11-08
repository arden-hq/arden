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
  const own = { timeline: drawTimeline, histogram: drawHistogram, heatmap: drawHeatmap }[
    specification.kind
  ];
  if (own !== undefined) {
    own(host, specification);
    return;
  }
  const kind = ["bar", "hbar", "line", "area", "scatter"].includes(specification.kind)
    ? specification.kind
    : "bar";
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
    kind === "hbar"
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
      kind === "hbar"
        ? Math.min(180, Math.max(72, width * 0.3))
        : Math.max(measuredLeft ?? 0, yLabelMargin(specification))
  };
  const frame = {
    x: margins.left,
    y: margins.top,
    width: Math.max(40, width - margins.left - margins.right),
    height: Math.max(40, height - margins.top - margins.bottom)
  };
  if (kind === "scatter") drawScatter(svg, frame, visible, specification);
  else if (kind === "hbar") drawHorizontalBars(svg, frame, visible, specification);
  else drawCartesian(svg, frame, visible, specification, kind);
  const children = [svg];
  if (series.length > 1)
    children.push(chartLegend(series, state, () => drawChart(host, specification, state)));
  host.replaceChildren(...children);
  if (kind !== "hbar" && measuredLeft === undefined) {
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
    if (kind === "scatter") {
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
      // Number(null) is 0: a missing value must stay missing, never become zero.
      values: values
        .map((value) => (value == null || value === "" ? null : Number(value)))
        .map((value) => (Number.isFinite(value) ? value : null))
    };
  });
}

function drawCartesian(svg, frame, series, specification, kind) {
  const labels = Array.isArray(specification.labels) ? specification.labels.map(String) : [];
  const count = Math.max(labels.length, ...series.map((item) => item.values.length));
  const stacked = kind === "bar" && specification.stacked === true;
  const extents = kind === "bar" ? barExtents(series, count, stacked) : null;
  const references = normalizeReferences(specification.references);
  const numbers = [
    ...(extents === null
      ? series.flatMap((item) => item.values.filter((value) => value != null))
      : extents.flat().flatMap((extent) => extent ?? [])),
    ...references.flatMap((reference) => reference.values)
  ];
  const domain = niceDomain(
    numbers,
    kind === "bar" || kind === "area",
    Math.max(2, Math.min(6, Math.floor(frame.height / 36)))
  );
  const y = (value) =>
    frame.y + frame.height - scale(value, domain.minimum, domain.maximum, frame.height);
  const x = (index) => frame.x + (frame.width * (index + 0.5)) / Math.max(1, count);
  drawNumericAxis(svg, frame, domain, y, specification, "y");
  drawCategoryAxis(svg, frame, labels, x, specification);
  drawReferences(svg, frame, references, y, "y");
  const zero = y(Math.min(domain.maximum, Math.max(domain.minimum, 0)));
  const lanes = stacked ? 1 : series.length;
  const slot = frame.width / Math.max(1, count);
  const markWidth = Math.max(2, Math.min(stacked ? 40 : 28, (slot - 4) / lanes));
  const dense = count > 24;
  series.forEach((item, seriesIndex) => {
    if (extents !== null) {
      item.values.forEach((value, index) => {
        const extent = extents[seriesIndex][index];
        if (extent == null) return;
        const top = y(Math.max(...extent));
        const bottom = y(Math.min(...extent));
        const lane = stacked ? 0 : seriesIndex;
        svg.append(
          svgElement("rect", {
            x: x(index) - (markWidth * lanes) / 2 + markWidth * lane,
            y: top,
            width: Math.max(1, markWidth - 2),
            height: Math.max(1, bottom - top),
            rx: 2,
            fill: item.color,
            ...(stacked ? { stroke: "var(--background)", "stroke-width": 1 } : {}),
            class: "chart-mark",
            tabindex: 0,
            ...tipAttributes(labels[index], item, value, specification)
          })
        );
        if (series.length === 1 && count <= 10) {
          svg.append(
            chartText(
              x(index),
              y(value) + (value >= 0 ? -6 : 14),
              formatValue(value, specification),
              "chart-value",
              "middle"
            )
          );
        }
      });
      return;
    }
    const runs = [[]];
    item.values.forEach((value, index) => {
      if (value == null) {
        if (runs.at(-1).length > 0) runs.push([]);
        return;
      }
      runs.at(-1).push({ x: x(index), y: y(value), value, index });
    });
    for (const run of runs) {
      if (run.length === 0) continue;
      const path = run
        .map((point, index) => `${index === 0 ? "M" : "L"}${point.x} ${point.y}`)
        .join(" ");
      if (kind === "area") {
        svg.append(
          svgElement("path", {
            d: `${path} L${run.at(-1).x} ${zero} L${run[0].x} ${zero} Z`,
            fill: item.color,
            "fill-opacity": 0.14
          })
        );
      }
      svg.append(
        svgElement("path", {
          d: path,
          fill: "none",
          stroke: item.color,
          "stroke-width": 2,
          "stroke-linejoin": "round",
          "stroke-linecap": "round"
        })
      );
      for (const point of run) {
        const hidden = dense && run.length > 1;
        svg.append(
          svgElement("circle", {
            cx: point.x,
            cy: point.y,
            r: hidden ? 5 : 4,
            fill: item.color,
            stroke: "var(--background)",
            "stroke-width": 2,
            class: hidden ? "chart-mark chart-point-dense" : "chart-mark",
            ...(hidden ? {} : { tabindex: 0 }),
            ...tipAttributes(labels[point.index], item, point.value, specification)
          })
        );
      }
    }
  });
  if (kind !== "scatter") {
    installCursor(svg, frame, series, labels, count, specification);
  }
}

function barExtents(series, count, stacked) {
  const positive = Array.from({ length: count }, () => 0);
  const negative = Array.from({ length: count }, () => 0);
  return series.map((item) =>
    item.values.map((value, index) => {
      if (value == null) return null;
      if (!stacked) return [0, value];
      const totals = value >= 0 ? positive : negative;
      totals[index] += value;
      return [totals[index] - value, totals[index]];
    })
  );
}

function drawHorizontalBars(svg, frame, series, specification) {
  const labels = Array.isArray(specification.labels) ? specification.labels.map(String) : [];
  const count = Math.max(labels.length, ...series.map((item) => item.values.length));
  const stacked = specification.stacked === true;
  const extents = barExtents(series, count, stacked);
  const references = normalizeReferences(specification.references);
  const domain = niceDomain(
    [
      ...extents.flat().flatMap((extent) => extent ?? []),
      ...references.flatMap((reference) => reference.values)
    ],
    true,
    Math.max(2, Math.min(6, Math.floor(frame.width / 72)))
  );
  const x = (value) => frame.x + scale(value, domain.minimum, domain.maximum, frame.width);
  const lanes = stacked ? 1 : series.length;
  const rowHeight = frame.height / Math.max(1, count * lanes);
  drawNumericAxis(svg, frame, domain, x, specification, "x");
  drawReferences(svg, frame, references, x, "x");
  labels.slice(0, count).forEach((label, index) => {
    const y = frame.y + (index * lanes + lanes / 2) * rowHeight;
    svg.append(
      chartText(
        frame.x - 9,
        y + 4,
        truncate(label, Math.max(8, Math.floor(frame.x / 7))),
        "chart-label",
        "end"
      )
    );
  });
  series.forEach((item, seriesIndex) => {
    item.values.forEach((value, index) => {
      const extent = extents[seriesIndex][index];
      if (extent == null) return;
      const start = x(Math.min(...extent));
      const end = x(Math.max(...extent));
      const lane = stacked ? 0 : seriesIndex;
      svg.append(
        svgElement("rect", {
          x: start,
          y: frame.y + (index * lanes + lane) * rowHeight + 3,
          width: Math.max(1, end - start),
          height: Math.max(4, rowHeight - 6),
          rx: 2,
          fill: item.color,
          ...(stacked ? { stroke: "var(--background)", "stroke-width": 1 } : {}),
          class: "chart-mark",
          tabindex: 0,
          ...tipAttributes(labels[index], item, value, specification)
        })
      );
    });
  });
  installCursor(svg, frame, series, labels, count, specification, true);
}

function drawScatter(svg, frame, series, specification) {
  const xValues = series.flatMap((item) => item.values.map((point) => point.x));
  const yValues = series.flatMap((item) => item.values.map((point) => point.y));
  const xDomain = niceDomain(
    xValues,
    false,
    Math.max(2, Math.min(6, Math.floor(frame.width / 72)))
  );
  const yDomain = niceDomain(
    yValues,
    false,
    Math.max(2, Math.min(6, Math.floor(frame.height / 36)))
  );
  const x = (value) => frame.x + scale(value, xDomain.minimum, xDomain.maximum, frame.width);
  const y = (value) =>
    frame.y + frame.height - scale(value, yDomain.minimum, yDomain.maximum, frame.height);
  drawNumericAxis(svg, frame, xDomain, x, specification, "x");
  drawNumericAxis(svg, frame, yDomain, y, specification, "y");
  const halo = hoverFill(svg, "circle");
  for (const item of series) {
    for (const point of item.values) {
      const mark = svgElement("circle", {
        cx: x(point.x),
        cy: y(point.y),
        r: Number(specification.pointRadius) || 4,
        fill: item.color,
        "fill-opacity": 0.82,
        class: "chart-mark",
        tabindex: 0,
        ...tipAttributes(point.label, item, point.y, specification),
        "data-tooltip": `${point.label}\n${item.name}: ${formatValue(point.y, specification)}\nx: ${formatValue(point.x, specification)}`
      });
      svg.append(mark);
      const radius = Number(specification.pointRadius) || 4;
      fillOnHover(mark, halo, { cx: x(point.x), cy: y(point.y), r: radius + 6 });
    }
  }
}

function drawNumericAxis(svg, frame, domain, project, specification, axis) {
  const horizontal = axis === "x";
  for (const value of domain.ticks) {
    const position = project(value);
    svg.append(
      svgElement(
        "line",
        horizontal
          ? {
              x1: position,
              x2: position,
              y1: frame.y,
              y2: frame.y + frame.height,
              class: "chart-grid"
            }
          : {
              x1: frame.x,
              x2: frame.x + frame.width,
              y1: position,
              y2: position,
              class: "chart-grid"
            }
      )
    );
    const tick = chartText(
      horizontal ? position : frame.x - 7,
      horizontal ? frame.y + frame.height + 18 : position + 4,
      formatValue(value, specification),
      "chart-axis",
      horizontal ? "middle" : "end"
    );
    if (!horizontal) tick.dataset.axis = "y";
    svg.append(tick);
  }
  const title = horizontal ? specification.xLabel : specification.yLabel;
  if (typeof title !== "string" || title.trim() === "") return;
  const text = chartText(
    horizontal ? frame.x + frame.width / 2 : 14,
    horizontal ? frame.y + frame.height + 39 : frame.y + frame.height / 2,
    title,
    "chart-axis-title",
    "middle"
  );
  if (!horizontal) text.setAttribute("transform", `rotate(-90 14 ${frame.y + frame.height / 2})`);
  svg.append(text);
}

function drawCategoryAxis(svg, frame, labels, project, specification) {
  const count = Math.max(1, labels.length);
  const estimated = Math.max(36, ...labels.map((label) => label.length * 6.4));
  const every = Math.max(1, Math.ceil(estimated / (frame.width / count)));
  const shown = labels.map((_, index) => index).filter((index) => index % every === 0);
  const last = labels.length - 1;
  const gap = last - shown.at(-1);
  if (gap >= every) shown.push(last);
  else if (gap > 0 && shown.length > 1) shown[shown.length - 1] = last;
  for (const index of shown) {
    svg.append(
      chartText(
        project(index),
        frame.y + frame.height + 18,
        truncate(labels[index], 18),
        "chart-axis",
        "middle"
      )
    );
  }
  if (typeof specification.xLabel === "string" && specification.xLabel.trim() !== "") {
    svg.append(
      chartText(
        frame.x + frame.width / 2,
        frame.y + frame.height + 39,
        specification.xLabel,
        "chart-axis-title",
        "middle"
      )
    );
  }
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

function normalizeReferences(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 3).flatMap((reference) => {
    const value = Number(reference?.value);
    if (reference?.value == null || !Number.isFinite(value)) return [];
    const to = reference?.to == null ? null : Number(reference.to);
    const label = typeof reference?.label === "string" ? reference.label : "";
    return Number.isFinite(to)
      ? [{ values: [value, to], band: true, label }]
      : [{ values: [value], band: false, label }];
  });
}

function drawReferences(svg, frame, references, project, axis) {
  const vertical = axis === "x";
  for (const reference of references) {
    const [first, second] = reference.values.map(project);
    if (reference.band) {
      const low = Math.min(first, second);
      const size = Math.abs(second - first);
      svg.append(
        svgElement(
          "rect",
          vertical
            ? { x: low, y: frame.y, width: size, height: frame.height, class: "chart-band" }
            : { x: frame.x, y: low, width: frame.width, height: size, class: "chart-band" }
        )
      );
    } else {
      svg.append(
        svgElement(
          "line",
          vertical
            ? {
                x1: first,
                x2: first,
                y1: frame.y,
                y2: frame.y + frame.height,
                class: "chart-reference"
              }
            : {
                x1: frame.x,
                x2: frame.x + frame.width,
                y1: first,
                y2: first,
                class: "chart-reference"
              }
        )
      );
    }
    if (reference.label === "") continue;
    const edge = reference.band ? Math.min(first, second) : first;
    svg.append(
      vertical
        ? chartText(edge + 4, frame.y + 10, reference.label, "chart-reference-label", "start")
        : chartText(
            frame.x + frame.width - 2,
            edge - 5,
            reference.label,
            "chart-reference-label",
            "end"
          )
    );
  }
}

function hoverFill(svg, tag, top = false) {
  const element = svgElement(tag, {
    class: "chart-band-hover",
    visibility: "hidden",
    "pointer-events": "none"
  });
  if (top) svg.append(element);
  else svg.prepend(element);
  return {
    element,
    show(attributes) {
      for (const [key, value] of Object.entries(attributes))
        element.setAttribute(key, String(value));
      element.setAttribute("visibility", "visible");
    },
    hide: () => element.setAttribute("visibility", "hidden")
  };
}

function fillOnHover(mark, fill, attributes) {
  mark.addEventListener("pointerenter", () => fill.show(attributes));
  mark.addEventListener("pointerleave", fill.hide);
}

function installCursor(svg, frame, series, labels, count, specification, horizontal = false) {
  const slot = (horizontal ? frame.height : frame.width) / Math.max(1, count);
  const band = svgElement("rect", {
    ...(horizontal
      ? { x: frame.x, width: frame.width, height: slot }
      : { y: frame.y, width: slot, height: frame.height }),
    class: "chart-band-hover",
    visibility: "hidden",
    "pointer-events": "none"
  });
  svg.prepend(band);
  const overlay = svgElement("rect", {
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
    fill: "transparent",
    class: "chart-cursor-area"
  });
  svg.append(overlay);
  let readout = null;
  const hide = () => {
    band.setAttribute("visibility", "hidden");
    hideTooltip(readout);
    readout = null;
  };
  overlay.addEventListener("pointermove", (event) => {
    const box = svg.getBoundingClientRect();
    const scale = box.width / Number(svg.getAttribute("width"));
    const local = horizontal
      ? (event.clientY - box.top) / scale - frame.y
      : (event.clientX - box.left) / scale - frame.x;
    const index = Math.max(0, Math.min(count - 1, Math.floor(local / slot)));
    band.setAttribute(horizontal ? "y" : "x", (horizontal ? frame.y : frame.x) + index * slot);
    band.setAttribute("visibility", "visible");
    const rows = series.flatMap((item) => {
      const value = item.values[index];
      return value == null
        ? []
        : [
            {
              name: item.name,
              color: item.color,
              value: formatValue(value, specification),
              amount: value
            }
          ];
    });
    readout ??= chartTooltipShell(
      Object.assign(document.createElement("div"), { className: "tooltip" })
    );
    readout.style.visibility = "visible";
    showTooltipContent(readout, chartTipContent(labels[index], rows, specification), {
      anchor: overlay,
      onDisconnect: hide
    });
    const tip = readout.getBoundingClientRect();
    const anchor = horizontal ? event.clientX : box.left + (frame.x + (index + 0.5) * slot) * scale;
    const left = anchor + 12 + tip.width < innerWidth - 5 ? anchor + 12 : anchor - 12 - tip.width;
    const top = horizontal
      ? box.top + (frame.y + (index + 0.5) * slot) * scale + 8
      : event.clientY - tip.height / 2;
    placeTooltip(readout, { x: left, y: top });
  });
  overlay.addEventListener("pointerleave", hide);
}

function niceDomain(values, includeZero, intervals) {
  let low = values.length === 0 ? 0 : Math.min(...values);
  let high = values.length === 0 ? 1 : Math.max(...values);
  if (includeZero) {
    low = Math.min(0, low);
    high = Math.max(0, high);
  }
  if (low === high) {
    const padding = Math.abs(low) * 0.1 || 1;
    low = includeZero && low === 0 ? 0 : low - padding;
    high += padding;
  }
  const round = (value) => Number(value.toPrecision(12));
  const base = 10 ** Math.floor(Math.log10((high - low) / intervals));
  let best = null;
  for (const magnitude of [base / 10, base, base * 10]) {
    for (const multiple of [1, 2, 2.5, 5]) {
      const step = round(multiple * magnitude);
      const first = Math.floor(round(low / step));
      const last = Math.ceil(round(high / step));
      if (last - first > intervals) continue;
      const span = (last - first) * step;
      if (best === null || span < best.span) best = { step, first, last, span };
    }
  }
  const { step, first, last } = best;
  const ticks = Array.from({ length: last - first + 1 }, (_, index) =>
    round((first + index) * step)
  );
  return { minimum: ticks[0], maximum: ticks.at(-1), ticks };
}

function scale(value, minimum, maximum, size) {
  return ((value - minimum) / (maximum - minimum)) * size;
}

function formatValue(value, specification) {
  if (typeof specification.format === "function") return String(specification.format(value));
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  const text = (key) => (typeof specification[key] === "string" ? specification[key] : "");
  return `${text("prefix")}${number}${text("suffix")}`;
}

function fromRows(specification) {
  if (!Array.isArray(specification.data)) return specification;
  const rows = specification.data.filter((row) => row !== null && typeof row === "object");
  const { kind, x, group } = specification;
  const unique = (field) => [...new Set(rows.map((row) => String(row[field])))];
  const fields = Array.isArray(specification.y) ? specification.y : [specification.y];
  const y = specification.y == null ? undefined : fields;
  if (kind === "timeline") return { ...specification, items: rows };
  if (kind === "histogram") return { ...specification, values: rows.map((row) => row[x]) };
  if (kind === "heatmap") {
    const columns = unique(x);
    const names = unique(fields[0]);
    const values = names.map(() => columns.map(() => null));
    for (const row of rows) {
      values[names.indexOf(String(row[fields[0]]))][columns.indexOf(String(row[x]))] =
        row[specification.value];
    }
    return { ...specification, rows: names, columns, values };
  }
  if (kind === "scatter") {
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

function tooltipText(label, series, value, specification) {
  const prefix = label == null || label === "" ? "" : `${label}\n`;
  return `${prefix}${series}: ${formatValue(value, specification)}`;
}

function truncate(value, length) {
  // oxlint-disable-next-line arden/restricted-owner -- the sandboxed document cannot import @arden-hq/std
  return value.length > length ? `${value.slice(0, Math.max(1, length - 1))}…` : value;
}

function svgElement(name, attributes, text) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  if (text != null) element.textContent = text;
  return element;
}

function chartText(x, y, text, className, anchor) {
  return svgElement(
    "text",
    {
      x,
      y,
      class: className,
      "text-anchor": anchor
    },
    text
  );
}
