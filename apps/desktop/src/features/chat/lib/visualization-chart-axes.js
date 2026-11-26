function drawNumericAxis(svg, frame, domain, project, specification, axis) {
  const horizontal = axis === CHART_AXIS.x;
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
  const vertical = axis === CHART_AXIS.x;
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
