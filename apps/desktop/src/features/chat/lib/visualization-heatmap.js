function drawHeatmap(host, specification) {
  host.classList.add("chart");
  const rows = (Array.isArray(specification.rows) ? specification.rows : []).map(String);
  const columns = (Array.isArray(specification.columns) ? specification.columns : []).map(String);
  const matrix = rows.map((_, row) =>
    columns.map((_, column) => {
      const value = specification.values?.[row]?.[column];
      const number = value == null || value === "" ? NaN : Number(value);
      return Number.isFinite(number) ? number : null;
    })
  );
  const numbers = matrix.flat().filter((value) => value !== null);
  if (numbers.length === 0) {
    const empty = Object.assign(document.createElement("p"), { textContent: "No values." });
    empty.setAttribute("role", "status");
    host.replaceChildren(empty);
    notifySize();
    return;
  }
  const minimum = Math.min(...numbers);
  const maximum = Math.max(...numbers);
  const diverging = minimum < 0 && maximum > 0;
  const strength = (value) => {
    if (diverging) return Math.abs(value) / Math.max(-minimum, maximum);
    return maximum === minimum ? 1 : (value - minimum) / (maximum - minimum);
  };
  const hue = (value) => (diverging && value < 0 ? SERIES_COLORS[1] : SERIES_COLORS[0]);
  const fill = (value) =>
    `color-mix(in oklab, ${hue(value)} ${Math.round(8 + strength(value) * 80)}%, var(--background))`;

  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const left = Math.min(
    width * 0.3,
    Math.max(40, Math.max(...rows.map((row) => row.length)) * 6.6 + 16)
  );
  const frame = { x: left, y: 8, width: Math.max(40, width - left - 14) };
  const cellWidth = frame.width / Math.max(1, columns.length);
  const cellHeight = Math.max(18, Math.min(36, cellWidth * 0.75));
  frame.height = rows.length * cellHeight;
  const height = frame.y + frame.height + (specification.xLabel ? 48 : 30);
  const svg = svgElement("svg", {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": specification.title || "Heatmap"
  });
  svg.append(svgElement("title", {}, specification.title || "Heatmap"));
  const labelChars = Math.max(4, Math.floor((left - 12) / 6.6));
  rows.forEach((row, index) => {
    svg.append(
      chartText(
        frame.x - 8,
        frame.y + index * cellHeight + cellHeight / 2 + 4,
        truncate(row, labelChars),
        "chart-label",
        "end"
      )
    );
  });
  drawCategoryAxis(
    svg,
    frame,
    columns,
    (index) => frame.x + cellWidth * (index + 0.5),
    specification
  );
  const printed = cellWidth >= 34 && rows.length * columns.length <= 240;
  const overlay = hoverFill(svg, "rect", true);
  matrix.forEach((cells, row) => {
    cells.forEach((value, column) => {
      const x = frame.x + column * cellWidth;
      const y = frame.y + row * cellHeight;
      const label = `${rows[row]}, ${columns[column]}`;
      const cellBox = {
        x: x + 1,
        y: y + 1,
        width: Math.max(1, cellWidth - 2),
        height: cellHeight - 2,
        rx: 3
      };
      if (value === null) {
        const missing = svgElement("rect", {
          ...cellBox,
          class: "chart-mark heatmap-missing",
          tabindex: 0,
          "data-tooltip": `${label}\nNo data`
        });
        svg.append(missing);
        fillOnHover(missing, overlay, cellBox);
        return;
      }
      const cell = svgElement("rect", {
        ...cellBox,
        fill: fill(value),
        class: "chart-mark",
        tabindex: 0,
        "data-tooltip": `${label}\n${formatValue(value, specification)}`
      });
      svg.append(cell);
      fillOnHover(cell, overlay, cellBox);
      if (!printed) return;
      const text = formatValue(value, specification);
      if (text.length * 6.2 + 6 > cellWidth) return;
      const printedValue = chartText(
        x + cellWidth / 2,
        y + cellHeight / 2 + 4,
        text,
        "heatmap-value",
        "middle"
      );
      if (strength(value) > 0.55) printedValue.classList.add("heatmap-value-strong");
      svg.append(printedValue);
    });
  });
  svg.append(overlay.element);
  const legend = Object.assign(document.createElement("div"), { className: "heatmap-scale" });
  const bar = Object.assign(document.createElement("span"), { className: "heatmap-scale-bar" });
  bar.style.background = diverging
    ? `linear-gradient(to right, ${fill(minimum)}, ${fill(0)}, ${fill(maximum)})`
    : `linear-gradient(to right, ${fill(minimum)}, ${fill(maximum)})`;
  legend.append(
    Object.assign(document.createElement("span"), {
      textContent: formatValue(minimum, specification)
    }),
    bar,
    Object.assign(document.createElement("span"), {
      textContent: formatValue(maximum, specification)
    })
  );
  host.replaceChildren(svg, legend);
  notifySize();
}
