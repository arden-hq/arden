function drawTimeline(host, specification) {
  host.classList.add("chart");
  const raw = Array.isArray(specification.items) ? specification.items : [];
  const dated = raw.some((item) => typeof item?.start === "string");
  const time = (value) => {
    if (value == null || value === "") return null;
    const parsed = typeof value === "string" ? Date.parse(value) : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const items = raw.flatMap((item, index) => {
    const start = time(item?.start);
    if (start == null) return [];
    const end = time(item?.end);
    const tone = Number(item?.tone);
    return [
      {
        label: typeof item?.label === "string" ? item.label : `Item ${index + 1}`,
        lane: typeof item?.lane === "string" ? item.lane : null,
        start,
        end: end != null && end > start ? end : null,
        color:
          SERIES_COLORS[(Number.isInteger(tone) && tone >= 1 ? tone - 1 : 0) % SERIES_COLORS.length]
      }
    ];
  });
  if (items.length === 0) {
    const empty = Object.assign(document.createElement("p"), { textContent: "No items." });
    empty.setAttribute("role", "status");
    host.replaceChildren(empty);
    notifySize();
    return;
  }
  const laned = items.some((item) => item.lane !== null);
  const lanes = laned
    ? [...new Set(items.map((item) => item.lane ?? ""))]
    : items.map((item) => item.label);
  const rowOf = (item, index) => (laned ? lanes.indexOf(item.lane ?? "") : index);
  const width = Math.max(240, Math.round(host.clientWidth || 640));
  const rowHeight = 34;
  const now = specification.now === true ? Date.now() : time(specification.now);
  const margins = {
    top: now == null ? 8 : 22,
    right: 24,
    bottom: 30,
    left: Math.min(
      width * 0.32,
      Math.max(56, Math.max(...lanes.map((lane) => lane.length)) * 6.6 + 18)
    )
  };
  const frame = {
    x: margins.left,
    y: margins.top,
    width: Math.max(40, width - margins.left - margins.right),
    height: lanes.length * rowHeight
  };
  const height = margins.top + frame.height + margins.bottom;
  const ends = items.map((item) => item.end ?? item.start);
  const domain = dated
    ? timeDomain(
        Math.min(...items.map((item) => item.start), now ?? Infinity),
        Math.max(...ends, now ?? -Infinity),
        frame.width
      )
    : niceDomain(
        [...items.map((item) => item.start), ...ends],
        false,
        Math.max(2, Math.min(6, Math.floor(frame.width / 72)))
      );
  const x = (value) => frame.x + scale(value, domain.minimum, domain.maximum, frame.width);
  const svg = svgElement("svg", {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": specification.title || "Timeline"
  });
  svg.append(svgElement("title", {}, specification.title || "Timeline"));
  const tickText = dated
    ? (value) => domain.format(value)
    : (value) => formatValue(value, specification);
  for (const tick of domain.ticks) {
    svg.append(
      svgElement("line", {
        x1: x(tick),
        x2: x(tick),
        y1: frame.y,
        y2: frame.y + frame.height,
        class: "chart-grid"
      }),
      chartText(
        x(tick),
        frame.y + frame.height + 18,
        tickText(tick),
        "chart-axis",
        x(tick) > frame.x + frame.width - 16 ? "end" : "middle"
      )
    );
  }
  const labelChars = Math.max(6, Math.floor((margins.left - 14) / 6.6));
  lanes.forEach((lane, row) => {
    const middle = frame.y + row * rowHeight + rowHeight / 2;
    svg.append(
      chartText(frame.x - 9, middle + 4, truncate(lane, labelChars), "chart-label", "end")
    );
    if (row > 0) {
      svg.append(
        svgElement("line", {
          x1: frame.x,
          x2: frame.x + frame.width,
          y1: frame.y + row * rowHeight,
          y2: frame.y + row * rowHeight,
          class: "chart-lane"
        })
      );
    }
  });
  const textWidth = (text) => text.length * 6.6;
  const nextStart = (item, index) =>
    Math.min(
      frame.x + frame.width,
      ...items
        .filter(
          (other, otherIndex) =>
            rowOf(other, otherIndex) === rowOf(item, index) && other.start > item.start
        )
        .map((other) => x(other.start) - (other.end == null ? 8 : 0))
    );
  const exact = (value) => (dated ? domain.exact(value) : tickText(value));
  const band = hoverFill(svg, "rect");
  const laneBand = (index, item) => ({
    x: frame.x,
    y: frame.y + rowOf(item, index) * rowHeight,
    width: frame.width,
    height: rowHeight
  });
  items.forEach((item, index) => {
    const middle = frame.y + rowOf(item, index) * rowHeight + rowHeight / 2;
    const when = item.end == null ? exact(item.start) : `${exact(item.start)} – ${exact(item.end)}`;
    const tooltip = `${item.label}\n${when}`;
    if (item.end == null) {
      const cx = x(item.start);
      const diamond = svgElement("path", {
        d: `M${cx} ${middle - 7} L${cx + 7} ${middle} L${cx} ${middle + 7} L${cx - 7} ${middle} Z`,
        fill: item.color,
        class: "chart-mark",
        tabindex: 0,
        "data-tooltip": tooltip
      });
      svg.append(diamond);
      fillOnHover(diamond, band, laneBand(index, item));
      if (laned && cx + 11 + textWidth(item.label) <= nextStart(item, index) - 4) {
        svg.append(chartText(cx + 11, middle + 4, item.label, "timeline-label", "start"));
      }
      return;
    }
    const left = x(item.start);
    const barWidth = Math.max(3, x(item.end) - left);
    const bar = svgElement("rect", {
      x: left,
      y: middle - 11,
      width: barWidth,
      height: 22,
      rx: 5,
      class: "chart-mark timeline-bar",
      tabindex: 0,
      "data-tooltip": tooltip
    });
    bar.style.setProperty("--tone", item.color);
    svg.append(bar);
    fillOnHover(bar, band, laneBand(index, item));
    if (!laned) return;
    if (textWidth(item.label) + 16 <= barWidth) {
      svg.append(chartText(left + 8, middle + 4, item.label, "timeline-label", "start"));
    } else if (left + barWidth + 6 + textWidth(item.label) <= nextStart(item, index) - 4) {
      svg.append(chartText(left + barWidth + 6, middle + 4, item.label, "timeline-label", "start"));
    }
  });
  if (now != null && now >= domain.minimum && now <= domain.maximum) {
    const position = x(now);
    svg.append(
      svgElement("line", {
        x1: position,
        x2: position,
        y1: frame.y - 4,
        y2: frame.y + frame.height,
        class: "chart-now"
      }),
      chartText(position, frame.y - 9, "Now", "chart-now-label", "middle")
    );
  }
  host.replaceChildren(svg);
  notifySize();
}

function timeDomain(start, end, width) {
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const steps = [
    ...[5, 10, 15, 30].map((n) => n * minute),
    ...[1, 2, 3, 6, 12].map((n) => n * hour),
    ...[1, 2, 7, 14].map((n) => n * day)
  ];
  const room = Math.max(2, Math.floor(width / 80));
  const span = Math.max(end - start, minute);
  const step = steps.find((candidate) => span / candidate <= room) ?? 28 * day;
  const offset = (value) => -new Date(value).getTimezoneOffset() * minute;
  const floor = (value) => Math.floor((value + offset(value)) / step) * step - offset(value);
  const minimum = floor(start);
  let maximum = floor(end);
  if (maximum < end) maximum += step;
  const ticks = [];
  for (let tick = minimum; tick <= maximum; tick += step) ticks.push(tick);
  const clock = new Intl.DateTimeFormat(undefined, {
    // oxlint-disable-next-line arden/restricted-owner -- the sandboxed document cannot import @arden-hq/std
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric" });
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const dateTime = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    // oxlint-disable-next-line arden/restricted-owner -- the sandboxed document cannot import @arden-hq/std
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
  const format = (value) => {
    if (step < day) return clock.format(value);
    return span <= 14 * day ? weekday.format(value) : date.format(value);
  };
  const exact = (value) => {
    if (step >= day) return date.format(value);
    return span <= day ? clock.format(value) : dateTime.format(value);
  };
  return { minimum, maximum, ticks, format, exact };
}
