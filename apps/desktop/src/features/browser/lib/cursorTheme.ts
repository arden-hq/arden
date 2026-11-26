export function readCursorTheme(): BrowserCursorTheme {
  const probe = document.createElement("span");
  probe.className = "badge";
  probe.dataset["tone"] = "accent";
  probe.dataset["size"] = "xs";
  probe.dataset["shape"] = "pill";
  probe.dataset["variant"] = "filled";
  probe.style.visibility = "hidden";
  document.body.append(probe);
  const tag = getComputedStyle(probe);
  const theme = {
    accent: tag.backgroundColor,
    onAccent: tag.color,
    foreground: getComputedStyle(document.documentElement)
      .getPropertyValue("--media-foreground")
      .trim(),
    font: tag.font,
    padding: tag.padding
  };
  probe.remove();
  return theme;
}

export function sameCursorTheme(a: BrowserCursorTheme | null, b: BrowserCursorTheme): boolean {
  return (
    a !== null &&
    a.accent === b.accent &&
    a.onAccent === b.onAccent &&
    a.foreground === b.foreground &&
    a.font === b.font &&
    a.padding === b.padding
  );
}
