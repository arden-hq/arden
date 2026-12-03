const SVG_NS = "http://www.w3.org/2000/svg";
const chartStates = new WeakMap();
const tooltipBodies = new Map();
let notifySize = () => {};

function el(tag, props) {
  return Object.assign(document.createElement(tag), props);
}

function svgElement(name, attributes, text) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, String(v));
  if (text != null) node.textContent = text;
  return node;
}

function chartText(x, y, text, className, anchor) {
  return svgElement("text", { x, y, class: className, "text-anchor": anchor }, text);
}

function formatValue(value, spec) {
  if (typeof spec.format === "function") return String(spec.format(value));
  const num = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  const pre = typeof spec.prefix === "string" ? spec.prefix : "";
  const suf = typeof spec.suffix === "string" ? spec.suffix : "";
  return `${pre}${num}${suf}`;
}

function truncate(value, length) {
  // oxlint-disable-next-line arden/restricted-owner -- the sandboxed document cannot import @arden-hq/std
  return value.length > length ? `${value.slice(0, Math.max(1, length - 1))}…` : value;
}

function emptyStatus(host, text, ...extra) {
  const empty = el("p", { textContent: text });
  empty.setAttribute("role", "status");
  host.replaceChildren(empty, ...extra);
  notifySize();
}

function makeSvg(width, height, title) {
  const svg = svgElement("svg", {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": title
  });
  svg.append(svgElement("title", {}, title));
  return svg;
}

function chartPart(part, tag = "div") {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(chartParts[part]))
    node.setAttribute(k === "className" ? "class" : k, String(v));
  return node;
}

function chartTooltipShell(element, active = true) {
  for (const [k, v] of Object.entries(chartTipShell)) {
    if (k === "className") for (const cls of v.split(" ")) element.classList.toggle(cls, active);
    else if (active) element.setAttribute(k, v);
    else element.removeAttribute(k);
  }
  return element;
}

function showTooltipContent(element, content, { anchor, onDisconnect }) {
  tooltipBodies.get(element)?.stop();
  const body = el("div", { className: "scroll-frame__body popover-body" });
  body.append(content);
  element.classList.add("scroll-frame");
  element.replaceChildren(body);
  element.style.display = "flex";
  document.body.append(element);
  tooltipBodies.set(element, {
    anchor,
    onDisconnect,
    stop: scrollFade.fadeEdges(body, { x: true })
  });
}

function hideTooltip(element) {
  if (element == null) return;
  tooltipBodies.get(element)?.stop();
  tooltipBodies.delete(element);
  element.remove();
}

function pruneTooltips(container) {
  for (const [element, binding] of tooltipBodies) {
    if (binding.anchor.isConnected && !container?.contains(binding.anchor)) continue;
    hideTooltip(element);
    binding.onDisconnect();
  }
}

function chartKey(color, name) {
  const swatch = svgElement("svg", {
    class: "chart-swatch",
    width: 9,
    height: 9,
    viewBox: "0 0 9 9",
    "aria-hidden": "true"
  });
  swatch.append(svgElement("rect", { width: 9, height: 9, rx: 2, fill: color }));
  const key = chartPart("key");
  key.append(swatch, el("span", { className: "chart-key__label", textContent: name }));
  return key;
}

function chartTipContent(title, rows, spec) {
  const tip = chartPart("tip");
  if (title != null && title !== "")
    tip.append(el("div", { className: "chart-tip__title", textContent: title }));
  const list = chartPart("tip-rows");
  const lines = chartPart("tip-lines");
  const row = (label, value, part) => {
    const line = chartPart(part);
    line.append(label, el("b", { textContent: value }));
    return line;
  };
  for (const item of rows)
    lines.append(
      row(item.color == null ? item.name : chartKey(item.color, item.name), item.value, "tip-row")
    );
  list.append(lines);
  if (rows.length > 1) {
    const total = rows.reduce((s, r) => s + (Number.isFinite(r.amount) ? r.amount : 0), 0);
    list.append(row("Total", formatValue(total, spec), "tip-total"));
  }
  tip.append(list);
  return tip;
}

function tipAttributes(label, series, value, spec) {
  const title = label == null ? "" : String(label);
  const formatted = formatValue(value, spec);
  return {
    "data-tooltip": `${title ? `${title}\n` : ""}${series.name}: ${formatted}`,
    "data-tip": JSON.stringify({
      title,
      rows: [{ name: series.name, color: series.color, value: formatted, amount: value }]
    })
  };
}

function placeTooltip(element, { x, y }) {
  const box = element.getBoundingClientRect();
  const inset = 5;
  const left = Math.max(inset, Math.min(x, innerWidth - box.width - inset));
  const top = Math.max(inset, Math.min(y, innerHeight - box.height - inset));
  element.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  element.style.visibility = "visible";
}

function hoverFill(svg, tag, top = false) {
  const node = svgElement(tag, {
    class: "chart-band-hover",
    visibility: "hidden",
    "pointer-events": "none"
  });
  if (top) svg.append(node);
  else svg.prepend(node);
  return {
    element: node,
    show(attrs) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      node.setAttribute("visibility", "visible");
    },
    hide: () => node.setAttribute("visibility", "hidden")
  };
}

function fillOnHover(mark, fill, attrs) {
  mark.addEventListener("pointerenter", () => fill.show(attrs));
  mark.addEventListener("pointerleave", fill.hide);
}

function installCursor(svg, frame, series, labels, count, spec, horizontal = false) {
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
    const ratio = box.width / Number(svg.getAttribute("width"));
    const local = horizontal
      ? (event.clientY - box.top) / ratio - frame.y
      : (event.clientX - box.left) / ratio - frame.x;
    const index = Math.max(0, Math.min(count - 1, Math.floor(local / slot)));
    band.setAttribute(horizontal ? "y" : "x", (horizontal ? frame.y : frame.x) + index * slot);
    band.setAttribute("visibility", "visible");
    const rows = series.flatMap((item) => {
      const value = item.values[index];
      return value == null
        ? []
        : [{ name: item.name, color: item.color, value: formatValue(value, spec), amount: value }];
    });
    readout ??= chartTooltipShell(el("div", { className: "tooltip" }));
    readout.style.visibility = "visible";
    showTooltipContent(readout, chartTipContent(labels[index], rows, spec), {
      anchor: overlay,
      onDisconnect: hide
    });
    const tip = readout.getBoundingClientRect();
    const anchor = horizontal ? event.clientX : box.left + (frame.x + (index + 0.5) * slot) * ratio;
    const left = anchor + 12 + tip.width < innerWidth - 5 ? anchor + 12 : anchor - 12 - tip.width;
    const top = horizontal
      ? box.top + (frame.y + (index + 0.5) * slot) * ratio + 8
      : event.clientY - tip.height / 2;
    placeTooltip(readout, { x: left, y: top });
  });
  overlay.addEventListener("pointerleave", hide);
}

const scale = (v, min, max, size) => ((v - min) / (max - min)) * size;
const yLabelMargin = (spec) => (spec.yLabel ? 62 : 48);

function niceDomain(values, includeZero, intervals, firstFit = false) {
  let low = values.length === 0 ? 0 : Math.min(...values);
  let high = values.length === 0 ? 1 : Math.max(...values);
  if (includeZero) {
    low = Math.min(0, low);
    high = Math.max(0, high);
  }
  if (low === high) {
    const pad = Math.abs(low) * 0.1 || 1;
    low = includeZero && low === 0 ? 0 : low - pad;
    high += pad;
  }
  const round = (v) => Number(v.toPrecision(12));
  const base = 10 ** Math.floor(Math.log10((high - low) / intervals));
  let best = null;
  for (const mag of firstFit ? [base, base * 10, base * 100] : [base / 10, base, base * 10]) {
    for (const mult of [1, 2, 2.5, 5]) {
      const step = round(mult * mag);
      const first = Math.floor(round(low / step));
      const last = Math.max(first + (firstFit ? 1 : 0), Math.ceil(round(high / step)));
      if (last - first > intervals) continue;
      const span = (last - first) * step;
      if (firstFit) {
        const ticks = Array.from({ length: last - first + 1 }, (_, i) => round((first + i) * step));
        return { minimum: ticks[0], maximum: ticks.at(-1), ticks };
      }
      if (best === null || span < best.span) best = { step, first, last, span };
    }
  }
  if (best === null) return { minimum: low, maximum: high, ticks: [low, high] };
  const ticks = Array.from({ length: best.last - best.first + 1 }, (_, i) =>
    round((best.first + i) * best.step)
  );
  return { minimum: ticks[0], maximum: ticks.at(-1), ticks };
}

function drawXTitle(svg, frame, label) {
  if (typeof label === "string" && label.trim() !== "")
    svg.append(
      chartText(
        frame.x + frame.width / 2,
        frame.y + frame.height + 39,
        label,
        "chart-axis-title",
        "middle"
      )
    );
}

function drawNumericAxis(svg, frame, domain, project, spec, axis) {
  const horiz = axis === "x";
  for (const v of domain.ticks) {
    const p = project(v);
    svg.append(
      svgElement(
        "line",
        horiz
          ? { x1: p, x2: p, y1: frame.y, y2: frame.y + frame.height, class: "chart-grid" }
          : { x1: frame.x, x2: frame.x + frame.width, y1: p, y2: p, class: "chart-grid" }
      )
    );
    const tick = chartText(
      horiz ? p : frame.x - 7,
      horiz ? frame.y + frame.height + 18 : p + 4,
      formatValue(v, spec),
      "chart-axis",
      horiz ? "middle" : "end"
    );
    if (!horiz) tick.dataset.axis = "y";
    svg.append(tick);
  }
  if (horiz) {
    drawXTitle(svg, frame, spec.xLabel);
    return;
  }
  if (typeof spec.yLabel !== "string" || spec.yLabel.trim() === "") return;
  const text = chartText(14, frame.y + frame.height / 2, spec.yLabel, "chart-axis-title", "middle");
  text.setAttribute("transform", `rotate(-90 14 ${frame.y + frame.height / 2})`);
  svg.append(text);
}

function drawCategoryAxis(svg, frame, labels, project, spec) {
  const count = Math.max(1, labels.length);
  const est = Math.max(36, ...labels.map((l) => l.length * 6.4));
  const every = Math.max(1, Math.ceil(est / (frame.width / count)));
  const shown = labels.map((_, i) => i).filter((i) => i % every === 0);
  const last = labels.length - 1;
  const gap = last - shown.at(-1);
  if (gap >= every) shown.push(last);
  else if (gap > 0 && shown.length > 1) shown[shown.length - 1] = last;
  for (const i of shown)
    svg.append(
      chartText(
        project(i),
        frame.y + frame.height + 18,
        truncate(labels[i], 18),
        "chart-axis",
        "middle"
      )
    );
  drawXTitle(svg, frame, spec.xLabel);
}

function normalizeReferences(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 3).flatMap((r) => {
    const value = Number(r?.value);
    if (r?.value == null || !Number.isFinite(value)) return [];
    const to = r?.to == null ? null : Number(r.to);
    const label = typeof r?.label === "string" ? r.label : "";
    return Number.isFinite(to)
      ? [{ values: [value, to], band: true, label }]
      : [{ values: [value], band: false, label }];
  });
}

function drawReferences(svg, frame, refs, project, axis) {
  const vert = axis === "x";
  for (const ref of refs) {
    const [a, b] = ref.values.map(project);
    if (ref.band) {
      const lo = Math.min(a, b);
      const sz = Math.abs(b - a);
      svg.append(
        svgElement(
          "rect",
          vert
            ? { x: lo, y: frame.y, width: sz, height: frame.height, class: "chart-band" }
            : { x: frame.x, y: lo, width: frame.width, height: sz, class: "chart-band" }
        )
      );
    } else {
      svg.append(
        svgElement(
          "line",
          vert
            ? { x1: a, x2: a, y1: frame.y, y2: frame.y + frame.height, class: "chart-reference" }
            : { x1: frame.x, x2: frame.x + frame.width, y1: a, y2: a, class: "chart-reference" }
        )
      );
    }
    if (!ref.label) continue;
    const edge = ref.band ? Math.min(a, b) : a;
    svg.append(
      vert
        ? chartText(edge + 4, frame.y + 10, ref.label, "chart-reference-label", "start")
        : chartText(frame.x + frame.width - 2, edge - 5, ref.label, "chart-reference-label", "end")
    );
  }
}

function barExtents(series, count, stacked) {
  const pos = Array.from({ length: count }, () => 0);
  const neg = Array.from({ length: count }, () => 0);
  return series.map((item) =>
    item.values.map((v, i) => {
      if (v == null) return null;
      if (!stacked) return [0, v];
      const t = v >= 0 ? pos : neg;
      t[i] += v;
      return [t[i] - v, t[i]];
    })
  );
}

function drawCartesian(svg, frame, series, spec, kind) {
  const labels = Array.isArray(spec.labels) ? spec.labels.map(String) : [];
  const count = Math.max(labels.length, ...series.map((s) => s.values.length));
  const stacked = kind === "bar" && spec.stacked === true;
  const extents = kind === "bar" ? barExtents(series, count, stacked) : null;
  const refs = normalizeReferences(spec.references);
  const numbers = [
    ...(extents === null
      ? series.flatMap((s) => s.values.filter((v) => v != null))
      : extents.flat().flatMap((e) => e ?? [])),
    ...refs.flatMap((r) => r.values)
  ];
  const domain = niceDomain(
    numbers,
    kind === "bar" || kind === "area",
    Math.max(2, Math.min(6, Math.floor(frame.height / 36)))
  );
  const y = (v) => frame.y + frame.height - scale(v, domain.minimum, domain.maximum, frame.height);
  const x = (i) => frame.x + (frame.width * (i + 0.5)) / Math.max(1, count);
  drawNumericAxis(svg, frame, domain, y, spec, "y");
  drawCategoryAxis(svg, frame, labels, x, spec);
  drawReferences(svg, frame, refs, y, "y");
  const zero = y(Math.min(domain.maximum, Math.max(domain.minimum, 0)));
  const lanes = stacked ? 1 : series.length;
  const markW = Math.max(
    2,
    Math.min(stacked ? 40 : 28, (frame.width / Math.max(1, count) - 4) / lanes)
  );
  const dense = count > 24;
  series.forEach((item, si) => {
    if (extents !== null) {
      item.values.forEach((v, i) => {
        const ext = extents[si][i];
        if (ext == null) return;
        const top = y(Math.max(...ext));
        const bottom = y(Math.min(...ext));
        svg.append(
          svgElement("rect", {
            x: x(i) - (markW * lanes) / 2 + markW * (stacked ? 0 : si),
            y: top,
            width: Math.max(1, markW - 2),
            height: Math.max(1, bottom - top),
            rx: 2,
            fill: item.color,
            ...(stacked ? { stroke: "var(--background)", "stroke-width": 1 } : {}),
            class: "chart-mark",
            tabindex: 0,
            ...tipAttributes(labels[i], item, v, spec)
          })
        );
        if (series.length === 1 && count <= 10)
          svg.append(
            chartText(
              x(i),
              y(v) + (v >= 0 ? -6 : 14),
              formatValue(v, spec),
              "chart-value",
              "middle"
            )
          );
      });
      return;
    }
    const runs = [[]];
    item.values.forEach((v, i) => {
      if (v == null) {
        if (runs.at(-1).length > 0) runs.push([]);
      } else runs.at(-1).push({ x: x(i), y: y(v), value: v, index: i });
    });
    for (const run of runs) {
      if (run.length === 0) continue;
      const d = run.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x} ${pt.y}`).join(" ");
      if (kind === "area")
        svg.append(
          svgElement("path", {
            d: `${d} L${run.at(-1).x} ${zero} L${run[0].x} ${zero} Z`,
            fill: item.color,
            "fill-opacity": 0.14
          })
        );
      svg.append(
        svgElement("path", {
          d,
          fill: "none",
          stroke: item.color,
          "stroke-width": 2,
          "stroke-linejoin": "round",
          "stroke-linecap": "round"
        })
      );
      for (const pt of run) {
        const hidden = dense && run.length > 1;
        svg.append(
          svgElement("circle", {
            cx: pt.x,
            cy: pt.y,
            r: hidden ? 5 : 4,
            fill: item.color,
            stroke: "var(--background)",
            "stroke-width": 2,
            class: hidden ? "chart-mark chart-point-dense" : "chart-mark",
            ...(hidden ? {} : { tabindex: 0 }),
            ...tipAttributes(labels[pt.index], item, pt.value, spec)
          })
        );
      }
    }
  });
  installCursor(svg, frame, series, labels, count, spec);
}

function drawHorizontalBars(svg, frame, series, spec) {
  const labels = Array.isArray(spec.labels) ? spec.labels.map(String) : [];
  const count = Math.max(labels.length, ...series.map((s) => s.values.length));
  const stacked = spec.stacked === true;
  const extents = barExtents(series, count, stacked);
  const refs = normalizeReferences(spec.references);
  const domain = niceDomain(
    [...extents.flat().flatMap((e) => e ?? []), ...refs.flatMap((r) => r.values)],
    true,
    Math.max(2, Math.min(6, Math.floor(frame.width / 72)))
  );
  const x = (v) => frame.x + scale(v, domain.minimum, domain.maximum, frame.width);
  const lanes = stacked ? 1 : series.length;
  const rowH = frame.height / Math.max(1, count * lanes);
  drawNumericAxis(svg, frame, domain, x, spec, "x");
  drawReferences(svg, frame, refs, x, "x");
  labels.slice(0, count).forEach((l, i) => {
    svg.append(
      chartText(
        frame.x - 9,
        frame.y + (i * lanes + lanes / 2) * rowH + 4,
        truncate(l, Math.max(8, Math.floor(frame.x / 7))),
        "chart-label",
        "end"
      )
    );
  });
  series.forEach((item, si) => {
    item.values.forEach((v, i) => {
      const ext = extents[si][i];
      if (ext == null) return;
      const start = x(Math.min(...ext));
      svg.append(
        svgElement("rect", {
          x: start,
          y: frame.y + (i * lanes + (stacked ? 0 : si)) * rowH + 3,
          width: Math.max(1, x(Math.max(...ext)) - start),
          height: Math.max(4, rowH - 6),
          rx: 2,
          fill: item.color,
          ...(stacked ? { stroke: "var(--background)", "stroke-width": 1 } : {}),
          class: "chart-mark",
          tabindex: 0,
          ...tipAttributes(labels[i], item, v, spec)
        })
      );
    });
  });
  installCursor(svg, frame, series, labels, count, spec, true);
}

function drawScatter(svg, frame, series, spec) {
  const xDomain = niceDomain(
    series.flatMap((s) => s.values.map((p) => p.x)),
    false,
    Math.max(2, Math.min(6, Math.floor(frame.width / 72)))
  );
  const yDomain = niceDomain(
    series.flatMap((s) => s.values.map((p) => p.y)),
    false,
    Math.max(2, Math.min(6, Math.floor(frame.height / 36)))
  );
  const x = (v) => frame.x + scale(v, xDomain.minimum, xDomain.maximum, frame.width);
  const y = (v) =>
    frame.y + frame.height - scale(v, yDomain.minimum, yDomain.maximum, frame.height);
  drawNumericAxis(svg, frame, xDomain, x, spec, "x");
  drawNumericAxis(svg, frame, yDomain, y, spec, "y");
  const halo = hoverFill(svg, "circle");
  const r = Number(spec.pointRadius) || 4;
  for (const item of series) {
    for (const pt of item.values) {
      const mark = svgElement("circle", {
        cx: x(pt.x),
        cy: y(pt.y),
        r,
        fill: item.color,
        "fill-opacity": 0.82,
        class: "chart-mark",
        tabindex: 0,
        ...tipAttributes(pt.label, item, pt.y, spec),
        "data-tooltip": `${pt.label}\n${item.name}: ${formatValue(pt.y, spec)}\nx: ${formatValue(pt.x, spec)}`
      });
      svg.append(mark);
      fillOnHover(mark, halo, { cx: x(pt.x), cy: y(pt.y), r: r + 6 });
    }
  }
}

function chart(target, input) {
  const host = typeof target === "string" ? document.getElementById(target) : target;
  if (!(host instanceof HTMLElement) || input == null) return;
  const spec = fromRows(input);
  const prev = chartStates.get(host);
  prev?.observer.disconnect();
  const state = { hidden: prev?.hidden ?? new Set(), observer: null };
  const draw = () => drawChart(host, spec, state);
  state.observer = new ResizeObserver(draw);
  chartStates.set(host, state);
  state.observer.observe(host);
  draw();
  if (prev === undefined)
    void document.fonts?.ready.then(() => chartStates.get(host) === state && draw());
}

function drawChart(host, spec, state, measuredLeft) {
  pruneTooltips(host);
  const own = { timeline: drawTimeline, histogram: drawHistogram, heatmap: drawHeatmap }[spec.kind];
  if (own !== undefined) return own(host, spec);
  const kind = ["bar", "hbar", "line", "area", "scatter"].includes(spec.kind) ? spec.kind : "bar";
  const series = normalizeSeries(spec.series, kind);
  const visible = series.filter((_, i) => !state.hidden.has(i));
  const legend = () =>
    series.length > 1 ? [chartLegend(series, state, () => drawChart(host, spec, state))] : [];
  if (visible.length === 0 || visible.every((s) => s.values.length === 0))
    return emptyStatus(host, "No data in the visible series.", ...legend());
  host.classList.add("chart");
  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const rows =
    spec.stacked === true
      ? Math.max(...visible.map((s) => s.values.length))
      : visible.reduce((n, s) => n + s.values.length, 0);
  const height =
    kind === "hbar" ? Math.max(180, rows * 25 + 44) : Math.max(190, Number(spec.height) || 230);
  const svg = makeSvg(width, height, spec.title || "Chart");
  const left =
    kind === "hbar"
      ? Math.min(180, Math.max(72, width * 0.3))
      : Math.max(measuredLeft ?? 0, yLabelMargin(spec));
  const bottom = spec.xLabel ? 48 : 34;
  const frame = {
    x: left,
    y: 12,
    width: Math.max(40, width - left - 14),
    height: Math.max(40, height - 12 - bottom)
  };
  if (kind === "scatter") drawScatter(svg, frame, visible, spec);
  else if (kind === "hbar") drawHorizontalBars(svg, frame, visible, spec);
  else drawCartesian(svg, frame, visible, spec, kind);
  host.replaceChildren(svg, ...legend());
  if (kind !== "hbar" && measuredLeft === undefined) {
    const widest = Math.max(
      0,
      ...[...svg.querySelectorAll(".chart-axis[data-axis='y']")].map((t) =>
        t.getComputedTextLength()
      )
    );
    const needed = Math.ceil(widest + 7 + (spec.yLabel ? 26 : 6));
    if (needed > left)
      return drawChart(host, spec, state, Math.min(needed, Math.round(width * 0.4)));
  }
  notifySize();
}

function normalizeSeries(rawSeries, kind) {
  if (!Array.isArray(rawSeries)) return [];
  return rawSeries.slice(0, SERIES_COLORS.length).map((raw, i) => {
    const values = [raw?.values, raw?.data].find(Array.isArray) ?? [];
    const base = {
      name: typeof raw?.name === "string" ? raw.name : `Series ${i + 1}`,
      color: SERIES_COLORS[i % SERIES_COLORS.length]
    };
    if (kind === "scatter") {
      return {
        ...base,
        values: values.flatMap((pt, pi) => {
          const x = Number(pt?.x);
          const y = Number(pt?.y);
          return Number.isFinite(x) && Number.isFinite(y)
            ? [{ x, y, label: String(pt?.label ?? pi + 1) }]
            : [];
        })
      };
    }
    return {
      ...base,
      values: values.map((v) => {
        const n = v == null || v === "" ? NaN : Number(v);
        return Number.isFinite(n) ? n : null;
      })
    };
  });
}

function chartLegend(series, state, redraw) {
  const legend = chartPart("legend");
  series.forEach((item, i) => {
    const btn = chartPart("series", "button");
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(!state.hidden.has(i)));
    btn.append(chartKey(item.color, item.name));
    btn.addEventListener("click", () => {
      if (state.hidden.has(i)) state.hidden.delete(i);
      else if (series.length - state.hidden.size > 1) state.hidden.add(i);
      redraw();
    });
    legend.append(btn);
  });
  return legend;
}

function fromRows(spec) {
  if (!Array.isArray(spec.data)) return spec;
  const rows = spec.data.filter((r) => r !== null && typeof r === "object");
  const { kind, x, group } = spec;
  const unique = (f) => [...new Set(rows.map((r) => String(r[f])))];
  const fields = Array.isArray(spec.y) ? spec.y : [spec.y];
  const y = spec.y == null ? undefined : fields;
  if (kind === "timeline") return { ...spec, items: rows };
  if (kind === "histogram") return { ...spec, values: rows.map((r) => r[x]) };
  if (kind === "heatmap") {
    const columns = unique(x);
    const names = unique(fields[0]);
    const values = names.map(() => columns.map(() => null));
    for (const r of rows)
      values[names.indexOf(String(r[fields[0]]))][columns.indexOf(String(r[x]))] = r[spec.value];
    return { ...spec, rows: names, columns, values };
  }
  if (kind === "scatter") {
    const names = group === undefined ? [y?.[0] ?? "Values"] : unique(group);
    return {
      ...spec,
      series: names.map((name) => ({
        name,
        values: rows
          .filter((r) => group === undefined || String(r[group]) === name)
          .map((r) => ({ x: r[x], y: r[y?.[0]], label: r[spec.label] }))
      }))
    };
  }
  if (group !== undefined) {
    const labels = unique(x);
    return {
      ...spec,
      labels,
      series: unique(group).map((name) => {
        const values = labels.map(() => null);
        for (const r of rows)
          if (String(r[group]) === name) values[labels.indexOf(String(r[x]))] = r[y?.[0]];
        return { name, values };
      })
    };
  }
  const keys = y ?? Object.keys(rows[0] ?? {}).filter((k) => k !== x);
  return {
    ...spec,
    labels: rows.map((r) => String(r[x])),
    series: keys.map((k) => ({ name: k, values: rows.map((r) => r[k] ?? null) }))
  };
}
