function drawCartesian(svg, frame, series, specification, kind) {
  const labels = Array.isArray(specification.labels) ? specification.labels.map(String) : [];
  const count = Math.max(labels.length, ...series.map((item) => item.values.length));
  const stacked = kind === CHART_KIND.bar && specification.stacked === true;
  const extents = kind === CHART_KIND.bar ? barExtents(series, count, stacked) : null;
  const references = normalizeReferences(specification.references);
  const numbers = [
    ...(extents === null
      ? series.flatMap((item) => item.values.filter((value) => value != null))
      : extents.flat().flatMap((extent) => extent ?? [])),
    ...references.flatMap((reference) => reference.values)
  ];
  const domain = niceDomain(
    numbers,
    kind === CHART_KIND.bar || kind === CHART_KIND.area,
    Math.max(2, Math.min(6, Math.floor(frame.height / 36)))
  );
  const y = (value) =>
    frame.y + frame.height - scale(value, domain.minimum, domain.maximum, frame.height);
  const x = (index) => frame.x + (frame.width * (index + 0.5)) / Math.max(1, count);
  drawNumericAxis(svg, frame, domain, y, specification, CHART_AXIS.y);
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
      if (kind === CHART_KIND.area) {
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
  if (kind !== CHART_KIND.scatter) {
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
  drawNumericAxis(svg, frame, domain, x, specification, CHART_AXIS.x);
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
  drawNumericAxis(svg, frame, xDomain, x, specification, CHART_AXIS.x);
  drawNumericAxis(svg, frame, yDomain, y, specification, CHART_AXIS.y);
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
