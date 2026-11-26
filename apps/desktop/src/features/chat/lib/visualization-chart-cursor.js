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

function tooltipText(label, series, value, specification) {
  const prefix = label == null || label === "" ? "" : `${label}\n`;
  return `${prefix}${series}: ${formatValue(value, specification)}`;
}
