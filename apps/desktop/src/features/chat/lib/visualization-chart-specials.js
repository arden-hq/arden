function drawTimeline(host, spec) {
  host.classList.add("chart");
  const raw = Array.isArray(spec.items) ? spec.items : [];
  const dated = raw.some((item) => typeof item?.start === "string");
  const time = (v) => {
    if (v == null || v === "") return null;
    const p = typeof v === "string" ? Date.parse(v) : Number(v);
    return Number.isFinite(p) ? p : null;
  };
  const items = raw.flatMap((item, i) => {
    const start = time(item?.start);
    if (start == null) return [];
    const end = time(item?.end);
    const tone = Number(item?.tone);
    return [
      {
        label: typeof item?.label === "string" ? item.label : `Item ${i + 1}`,
        lane: typeof item?.lane === "string" ? item.lane : null,
        start,
        end: end != null && end > start ? end : null,
        color:
          SERIES_COLORS[(Number.isInteger(tone) && tone >= 1 ? tone - 1 : 0) % SERIES_COLORS.length]
      }
    ];
  });
  if (items.length === 0) return emptyStatus(host, "No items.");
  const laned = items.some((i) => i.lane !== null);
  const lanes = laned ? [...new Set(items.map((i) => i.lane ?? ""))] : items.map((i) => i.label);
  const rowOf = (item, i) => (laned ? lanes.indexOf(item.lane ?? "") : i);
  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const rowH = 34;
  const now = spec.now === true ? Date.now() : time(spec.now);
  const left = Math.min(
    width * 0.32,
    Math.max(56, Math.max(...lanes.map((l) => l.length)) * 6.6 + 18)
  );
  const top = now == null ? 8 : 22;
  const frame = {
    x: left,
    y: top,
    width: Math.max(40, width - left - 24),
    height: lanes.length * rowH
  };
  const ends = items.map((i) => i.end ?? i.start);
  const domain = dated
    ? timeDomain(
        Math.min(...items.map((i) => i.start), now ?? Infinity),
        Math.max(...ends, now ?? -Infinity),
        frame.width
      )
    : niceDomain(
        [...items.map((i) => i.start), ...ends],
        false,
        Math.max(2, Math.min(6, Math.floor(frame.width / 72)))
      );
  const x = (v) => frame.x + scale(v, domain.minimum, domain.maximum, frame.width);
  const svg = makeSvg(width, top + frame.height + 30, spec.title || "Timeline");
  const tickText = dated ? (v) => domain.format(v) : (v) => formatValue(v, spec);
  for (const t of domain.ticks) {
    svg.append(
      svgElement("line", {
        x1: x(t),
        x2: x(t),
        y1: frame.y,
        y2: frame.y + frame.height,
        class: "chart-grid"
      }),
      chartText(
        x(t),
        frame.y + frame.height + 18,
        tickText(t),
        "chart-axis",
        x(t) > frame.x + frame.width - 16 ? "end" : "middle"
      )
    );
  }
  const labelChars = Math.max(6, Math.floor((left - 14) / 6.6));
  lanes.forEach((lane, row) => {
    svg.append(
      chartText(
        frame.x - 9,
        frame.y + row * rowH + rowH / 2 + 4,
        truncate(lane, labelChars),
        "chart-label",
        "end"
      )
    );
    if (row > 0)
      svg.append(
        svgElement("line", {
          x1: frame.x,
          x2: frame.x + frame.width,
          y1: frame.y + row * rowH,
          y2: frame.y + row * rowH,
          class: "chart-lane"
        })
      );
  });
  const textW = (t) => t.length * 6.6;
  const nextStart = (item, i) =>
    Math.min(
      frame.x + frame.width,
      ...items
        .filter((o, oi) => rowOf(o, oi) === rowOf(item, i) && o.start > item.start)
        .map((o) => x(o.start) - (o.end == null ? 8 : 0))
    );
  const exact = (v) => (dated ? domain.exact(v) : tickText(v));
  const band = hoverFill(svg, "rect");
  items.forEach((item, i) => {
    const row = rowOf(item, i);
    const mid = frame.y + row * rowH + rowH / 2;
    const tooltip = `${item.label}\n${item.end == null ? exact(item.start) : `${exact(item.start)} – ${exact(item.end)}`}`;
    const laneBox = { x: frame.x, y: frame.y + row * rowH, width: frame.width, height: rowH };
    if (item.end == null) {
      const cx = x(item.start);
      const mark = svgElement("path", {
        d: `M${cx} ${mid - 7} L${cx + 7} ${mid} L${cx} ${mid + 7} L${cx - 7} ${mid} Z`,
        fill: item.color,
        class: "chart-mark",
        tabindex: 0,
        "data-tooltip": tooltip
      });
      svg.append(mark);
      fillOnHover(mark, band, laneBox);
      if (laned && cx + 11 + textW(item.label) <= nextStart(item, i) - 4)
        svg.append(chartText(cx + 11, mid + 4, item.label, "timeline-label", "start"));
      return;
    }
    const barLeft = x(item.start);
    const barW = Math.max(3, x(item.end) - barLeft);
    const bar = svgElement("rect", {
      x: barLeft,
      y: mid - 11,
      width: barW,
      height: 22,
      rx: 5,
      class: "chart-mark timeline-bar",
      tabindex: 0,
      "data-tooltip": tooltip
    });
    bar.style.setProperty("--tone", item.color);
    svg.append(bar);
    fillOnHover(bar, band, laneBox);
    if (!laned) return;
    if (textW(item.label) + 16 <= barW)
      svg.append(chartText(barLeft + 8, mid + 4, item.label, "timeline-label", "start"));
    else if (barLeft + barW + 6 + textW(item.label) <= nextStart(item, i) - 4)
      svg.append(chartText(barLeft + barW + 6, mid + 4, item.label, "timeline-label", "start"));
  });
  if (now != null && now >= domain.minimum && now <= domain.maximum) {
    const p = x(now);
    svg.append(
      svgElement("line", {
        x1: p,
        x2: p,
        y1: frame.y - 4,
        y2: frame.y + frame.height,
        class: "chart-now"
      }),
      chartText(p, frame.y - 9, "Now", "chart-now-label", "middle")
    );
  }
  host.replaceChildren(svg);
  notifySize();
}

function timeDomain(start, end, width) {
  const min = 60_000;
  const hr = 60 * min;
  const day = 24 * hr;
  const steps = [
    ...[5, 10, 15, 30].map((n) => n * min),
    ...[1, 2, 3, 6, 12].map((n) => n * hr),
    ...[1, 2, 7, 14].map((n) => n * day)
  ];
  const span = Math.max(end - start, min);
  const step = steps.find((c) => span / c <= Math.max(2, Math.floor(width / 80))) ?? 28 * day;
  const off = (v) => -new Date(v).getTimezoneOffset() * min;
  const floor = (v) => Math.floor((v + off(v)) / step) * step - off(v);
  const minimum = floor(start);
  let maximum = floor(end);
  if (maximum < end) maximum += step;
  const ticks = [];
  for (let t = minimum; t <= maximum; t += step) ticks.push(t);
  const fmt = (opts) => new Intl.DateTimeFormat(undefined, opts);
  // oxlint-disable-next-line arden/restricted-owner -- the sandboxed document cannot import @arden-hq/std
  const clockOpts = { hour: "numeric", minute: "2-digit", hour12: true };
  const clock = fmt(clockOpts);
  const weekday = fmt({ weekday: "short", day: "numeric" });
  const date = fmt({ month: "short", day: "numeric" });
  const dateTime = fmt({ weekday: "short", month: "short", day: "numeric", ...clockOpts });
  return {
    minimum,
    maximum,
    ticks,
    format: (v) => {
      if (step < day) return clock.format(v);
      return (span <= 14 * day ? weekday : date).format(v);
    },
    exact: (v) => {
      if (step >= day) return date.format(v);
      return (span <= day ? clock : dateTime).format(v);
    }
  };
}

function drawHistogram(host, spec) {
  host.classList.add("chart");
  const values = (Array.isArray(spec.values) ? spec.values : [])
    .map((v) => (v == null || v === "" ? NaN : Number(v)))
    .filter(Number.isFinite);
  if (values.length === 0) return emptyStatus(host, "No values.");
  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const height = Math.max(190, Number(spec.height) || 230);
  const left = yLabelMargin({ yLabel: spec.yLabel ?? "Count" });
  const bottom = spec.xLabel ? 48 : 34;
  const frame = {
    x: left,
    y: 12,
    width: Math.max(40, width - left - 14),
    height: Math.max(40, height - 12 - bottom)
  };
  const target = Math.max(
    3,
    Math.min(40, Number(spec.bins) || Math.ceil(Math.log2(values.length)) + 1)
  );
  const edges = niceDomain(values, false, target, true).ticks;
  const counts = edges.slice(0, -1).map(() => 0);
  for (const v of values) {
    const i = edges.findIndex((e, at) => at > 0 && v < e);
    counts[i < 0 ? counts.length - 1 : i - 1] += 1;
  }
  const xMin = edges[0];
  const xMax = edges.at(-1);
  const yDomain = niceDomain(counts, true, Math.max(2, Math.min(6, Math.floor(frame.height / 36))));
  const x = (v) => frame.x + scale(v, xMin, xMax, frame.width);
  const y = (v) =>
    frame.y + frame.height - scale(v, yDomain.minimum, yDomain.maximum, frame.height);
  const svg = makeSvg(width, height, spec.title || "Histogram");
  drawNumericAxis(svg, frame, yDomain, y, { yLabel: spec.yLabel ?? "Count" }, "y");
  const every = Math.max(1, Math.ceil(edges.length / Math.max(2, Math.floor(frame.width / 64))));
  edges.forEach((edge, i) => {
    if (i % every !== 0 && i !== edges.length - 1) return;
    if (i !== edges.length - 1 && edges.length - 1 - i < every) return;
    svg.append(
      chartText(
        x(edge),
        frame.y + frame.height + 18,
        formatValue(edge, spec),
        "chart-axis",
        i === edges.length - 1 ? "end" : "middle"
      )
    );
  });
  drawXTitle(svg, frame, spec.xLabel);
  const band = hoverFill(svg, "rect");
  counts.forEach((count, i) => {
    if (count === 0) return;
    const l = x(edges[i]);
    const r = x(edges[i + 1]);
    const top = y(count);
    const bar = svgElement("rect", {
      x: l + 0.5,
      y: top,
      width: Math.max(1, r - l - 1),
      height: Math.max(1, y(0) - top),
      fill: SERIES_COLORS[0],
      class: "chart-mark",
      tabindex: 0,
      "data-tooltip": `${formatValue(edges[i], spec)} – ${formatValue(edges[i + 1], spec)}\n${count} of ${values.length}`
    });
    svg.append(bar);
    fillOnHover(bar, band, { x: l, y: frame.y, width: r - l, height: frame.height });
  });
  drawReferences(
    svg,
    frame,
    normalizeReferences(spec.references).filter((r) =>
      r.values.every((v) => v >= xMin && v <= xMax)
    ),
    x,
    "x"
  );
  host.replaceChildren(svg);
  notifySize();
}

function drawHeatmap(host, spec) {
  host.classList.add("chart");
  const rows = (Array.isArray(spec.rows) ? spec.rows : []).map(String);
  const cols = (Array.isArray(spec.columns) ? spec.columns : []).map(String);
  const matrix = rows.map((_, r) =>
    cols.map((_, c) => {
      const v = spec.values?.[r]?.[c];
      const n = v == null || v === "" ? NaN : Number(v);
      return Number.isFinite(n) ? n : null;
    })
  );
  const nums = matrix.flat().filter((v) => v !== null);
  if (nums.length === 0) return emptyStatus(host, "No values.");
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const diverging = min < 0 && max > 0;
  const strength = (v) => {
    if (diverging) return Math.abs(v) / Math.max(-min, max);
    return max === min ? 1 : (v - min) / (max - min);
  };
  const fill = (v) =>
    `color-mix(in oklab, ${diverging && v < 0 ? SERIES_COLORS[1] : SERIES_COLORS[0]} ${Math.round(8 + strength(v) * 80)}%, var(--background))`;
  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const left = Math.min(
    width * 0.3,
    Math.max(40, Math.max(...rows.map((r) => r.length)) * 6.6 + 16)
  );
  const frameW = Math.max(40, width - left - 14);
  const cellW = frameW / Math.max(1, cols.length);
  const cellH = Math.max(18, Math.min(36, cellW * 0.75));
  const frame = { x: left, y: 8, width: frameW, height: rows.length * cellH };
  const svg = makeSvg(
    width,
    frame.y + frame.height + (spec.xLabel ? 48 : 30),
    spec.title || "Heatmap"
  );
  const labelChars = Math.max(4, Math.floor((left - 12) / 6.6));
  rows.forEach((row, i) =>
    svg.append(
      chartText(
        frame.x - 8,
        frame.y + i * cellH + cellH / 2 + 4,
        truncate(row, labelChars),
        "chart-label",
        "end"
      )
    )
  );
  drawCategoryAxis(svg, frame, cols, (i) => frame.x + cellW * (i + 0.5), spec);
  const printed = cellW >= 34 && rows.length * cols.length <= 240;
  const overlay = hoverFill(svg, "rect", true);
  matrix.forEach((cells, r) => {
    cells.forEach((v, c) => {
      const cx = frame.x + c * cellW;
      const cy = frame.y + r * cellH;
      const box = { x: cx + 1, y: cy + 1, width: Math.max(1, cellW - 2), height: cellH - 2, rx: 3 };
      const label = `${rows[r]}, ${cols[c]}`;
      const rect = svgElement("rect", {
        ...box,
        ...(v === null
          ? { class: "chart-mark heatmap-missing" }
          : { fill: fill(v), class: "chart-mark" }),
        tabindex: 0,
        "data-tooltip": `${label}\n${v === null ? "No data" : formatValue(v, spec)}`
      });
      svg.append(rect);
      fillOnHover(rect, overlay, box);
      if (v === null || !printed) return;
      const text = formatValue(v, spec);
      if (text.length * 6.2 + 6 > cellW) return;
      const node = chartText(cx + cellW / 2, cy + cellH / 2 + 4, text, "heatmap-value", "middle");
      if (strength(v) > 0.55) node.classList.add("heatmap-value-strong");
      svg.append(node);
    });
  });
  svg.append(overlay.element);
  const legend = el("div", { className: "heatmap-scale" });
  const bar = el("span", { className: "heatmap-scale-bar" });
  bar.style.background = diverging
    ? `linear-gradient(to right, ${fill(min)}, ${fill(0)}, ${fill(max)})`
    : `linear-gradient(to right, ${fill(min)}, ${fill(max)})`;
  legend.append(
    el("span", { textContent: formatValue(min, spec) }),
    bar,
    el("span", { textContent: formatValue(max, spec) })
  );
  host.replaceChildren(svg, legend);
  notifySize();
}
