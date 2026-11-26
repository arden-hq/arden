function formatValue(value, specification) {
  if (typeof specification.format === "function") return String(specification.format(value));
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  const text = (key) => (typeof specification[key] === "string" ? specification[key] : "");
  return `${text("prefix")}${number}${text("suffix")}`;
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
