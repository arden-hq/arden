function drawHistogram(host, specification) {
  host.classList.add("chart");
  const values = (Array.isArray(specification.values) ? specification.values : [])
    .map((value) => (value == null || value === "" ? NaN : Number(value)))
    .filter(Number.isFinite);
  if (values.length === 0) {
    const empty = Object.assign(document.createElement("p"), { textContent: "No values." });
    empty.setAttribute("role", "status");
    host.replaceChildren(empty);
    notifySize();
    return;
  }
  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const height = Math.max(190, Number(specification.height) || 230);
  const margins = {
    top: 12,
    right: 14,
    bottom: specification.xLabel ? 48 : 34,
    left: yLabelMargin({ yLabel: specification.yLabel ?? "Count" })
  };
  const frame = {
    x: margins.left,
    y: margins.top,
    width: Math.max(40, width - margins.left - margins.right),
    height: Math.max(40, height - margins.top - margins.bottom)
  };
  const target = Math.max(
    3,
    Math.min(40, Number(specification.bins) || Math.ceil(Math.log2(values.length)) + 1)
  );
  const edges = histogramEdges(values, target);
  const counts = edges.slice(0, -1).map(() => 0);
  for (const value of values) {
    const index = edges.findIndex((edge, at) => at > 0 && value < edge);
    counts[index < 0 ? counts.length - 1 : index - 1] += 1;
  }
  const xDomain = { minimum: edges[0], maximum: edges.at(-1) };
  const yDomain = niceDomain(counts, true, Math.max(2, Math.min(6, Math.floor(frame.height / 36))));
  const x = (value) => frame.x + scale(value, xDomain.minimum, xDomain.maximum, frame.width);
  const y = (value) =>
    frame.y + frame.height - scale(value, yDomain.minimum, yDomain.maximum, frame.height);
  const svg = svgElement("svg", {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": specification.title || "Histogram"
  });
  svg.append(svgElement("title", {}, specification.title || "Histogram"));
  drawNumericAxis(svg, frame, yDomain, y, { yLabel: specification.yLabel ?? "Count" }, "y");
  const every = Math.max(1, Math.ceil(edges.length / Math.max(2, Math.floor(frame.width / 64))));
  edges.forEach((edge, index) => {
    if (index % every !== 0 && index !== edges.length - 1) return;
    if (index !== edges.length - 1 && edges.length - 1 - index < every) return;
    svg.append(
      chartText(
        x(edge),
        frame.y + frame.height + 18,
        formatValue(edge, specification),
        "chart-axis",
        index === edges.length - 1 ? "end" : "middle"
      )
    );
  });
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
  const color = SERIES_COLORS[0];
  const band = hoverFill(svg, "rect");
  counts.forEach((count, index) => {
    if (count === 0) return;
    const left = x(edges[index]);
    const right = x(edges[index + 1]);
    const top = y(count);
    const range = `${formatValue(edges[index], specification)} – ${formatValue(edges[index + 1], specification)}`;
    const bar = svgElement("rect", {
      x: left + 0.5,
      y: top,
      width: Math.max(1, right - left - 1),
      height: Math.max(1, y(0) - top),
      fill: color,
      class: "chart-mark",
      tabindex: 0,
      "data-tooltip": `${range}\n${count} of ${values.length}`
    });
    svg.append(bar);
    fillOnHover(bar, band, { x: left, y: frame.y, width: right - left, height: frame.height });
  });
  const inside = (value) => value >= xDomain.minimum && value <= xDomain.maximum;
  drawReferences(
    svg,
    frame,
    normalizeReferences(specification.references).filter((reference) =>
      reference.values.every(inside)
    ),
    x,
    "x"
  );
  host.replaceChildren(svg);
  notifySize();
}

function histogramEdges(values, target) {
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (low === high) {
    low -= Math.abs(low) * 0.1 || 1;
    high += Math.abs(high) * 0.1 || 1;
  }
  const round = (value) => Number(value.toPrecision(12));
  const base = 10 ** Math.floor(Math.log10((high - low) / target));
  for (const magnitude of [base, base * 10, base * 100]) {
    for (const multiple of [1, 2, 2.5, 5]) {
      const step = round(multiple * magnitude);
      const first = Math.floor(round(low / step));
      const last = Math.max(first + 1, Math.ceil(round(high / step)));
      if (last - first <= target) {
        return Array.from({ length: last - first + 1 }, (_, index) =>
          round((first + index) * step)
        );
      }
    }
  }
  return [low, high];
}
