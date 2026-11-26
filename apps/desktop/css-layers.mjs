const STYLES_FILE = "styles.css";


export const LAYER_ORDER = ["theme", "base", "vendor", "components", "primitives", "shell", "features", "utilities"];

export const DESIGN_HOME = new Map([
  ["design/base.css", "theme"],
  ["design/tokens.css", "theme"],
  ["design/chart-palette.css", "theme"],
  ["design/shell-chrome.css", "theme"],
  ["design/reset.css", "base"],
  ["design/transitions-held.css", "theme"],
  ["design/dp.css", "primitives"],
  ["design/reduced-motion.css", "primitives"],
  ["design/app.css", "primitives"],
  ["design/foundation.css", "primitives"],
  ["design/scroll.css", "primitives"],
  ["design/typeset.css", "primitives"],
  ["design/list-performance.css", "primitives"],
  ["design/utility-overrides.css", "utilities"]
]);

export const NO_LAYER = new Set(["features/chat/lib/visualization.css"]);

export function layerOf(path) {
  if (NO_LAYER.has(path)) return null;
  if (path.startsWith("node_modules/") || path.includes("/node_modules/")) return "vendor";
  if (path === STYLES_FILE) return "primitives";
  const designHome = DESIGN_HOME.get(path);
  if (designHome) return designHome;
  if (path.startsWith("app/")) return "shell";
  if (path.startsWith("components/")) return "primitives";
  return "features";
}

export const isFeatureCssInDesign = (path) => path.startsWith("design/") && !DESIGN_HOME.has(path);

/**
 * @import` and `@source` of its own,
 */
const ENTRY_SHEETS = [/(?:^|\/)src\/styles\.css$/, /(?:^|\/)tests\/fixtures\/[^/]+\/styles\.css$/, /^styles\.css$/];
export const isEntrySheet = (path, code = "") =>
  ENTRY_SHEETS.some((pattern) => pattern.test(path)) || /@import\s+["'](?:tailwindcss|[^"']*\/styles\.css)["']/.test(code);
