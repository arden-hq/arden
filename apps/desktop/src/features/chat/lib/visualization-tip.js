function parseChartTip(source) {
  try {
    const tip = JSON.parse(source ?? "null");
    return tip !== null && Array.isArray(tip.rows) ? tip : null;
  } catch {
    return null;
  }
}
