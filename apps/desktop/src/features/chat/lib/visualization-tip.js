const CHART_PART_PROP = Object.freeze({ className: "className" });

function chartPart(part, tag = "div") {
  const element = document.createElement(tag);
  const attributes = chartPartAttributes({
    part,
    stack: stackAttributes,
    hairlines: chartHairlines
  });
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined)
      element.setAttribute(name === CHART_PART_PROP.className ? "class" : name, String(value));
  }
  return element;
}

function chartTooltipShell(element, chart = true) {
  for (const [name, value] of Object.entries(chartTipShellAttributes())) {
    if (name === CHART_PART_PROP.className) {
      for (const className of value.split(" ")) element.classList.toggle(className, chart);
    } else if (chart) element.setAttribute(name, value);
    else element.removeAttribute(name);
  }
  return element;
}

const tooltipBodies = new Map();

function showTooltipContent(element, content, { anchor, onDisconnect }) {
  tooltipBodies.get(element)?.stop();
  const body = Object.assign(document.createElement("div"), {
    className: "scroll-frame__body"
  });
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
  const label = Object.assign(document.createElement("span"), {
    className: "chart-key__label",
    textContent: name
  });
  key.append(swatch, label);
  return key;
}

function chartTipContent(title, rows, specification) {
  const tip = chartPart("tip");
  if (title != null && title !== "") {
    tip.append(
      Object.assign(document.createElement("div"), {
        className: "chart-tip__title",
        textContent: title
      })
    );
  }
  const list = chartPart("tip-rows");
  const lines = chartPart("tip-lines");
  const row = (label, value, part) => {
    const line = chartPart(part);
    line.append(label, Object.assign(document.createElement("b"), { textContent: value }));
    return line;
  };
  for (const item of rows) {
    lines.append(
      row(item.color == null ? item.name : chartKey(item.color, item.name), item.value, "tip-row")
    );
  }
  list.append(lines);
  if (rows.length > 1) {
    const total = rows.reduce(
      (sum, item) => sum + (Number.isFinite(item.amount) ? item.amount : 0),
      0
    );
    list.append(row("Total", formatValue(total, specification), "tip-total"));
  }
  tip.append(list);
  return tip;
}

function parseChartTip(source) {
  try {
    const tip = JSON.parse(source ?? "null");
    return tip !== null && Array.isArray(tip.rows) ? tip : null;
  } catch {
    return null;
  }
}

function tipAttributes(label, series, value, specification) {
  const title = label == null ? "" : String(label);
  const rows = [
    {
      name: series.name,
      color: series.color,
      value: formatValue(value, specification),
      amount: value
    }
  ];
  return {
    "data-tooltip": tooltipText(label, series.name, value, specification),
    "data-tip": JSON.stringify({ title, rows })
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
