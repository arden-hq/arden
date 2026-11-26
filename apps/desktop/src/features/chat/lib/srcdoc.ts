import { stackAttributes } from "@/components/layout/stackAttributes";
import {
  CHART_PART,
  chartPartAttributes,
  chartTipShellAttributes
} from "@/components/ui/charts/chartLayoutRecipe";
import { SERIES_COUNT } from "@/components/ui/charts/series";
import { ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { ROOT_THEME, type RootTheme } from "@/lib/theme/rootTheme";
import { createScrollFadeRuntime, SCROLL_FADE_OPTIONS } from "@/components/ui/scrollFadeRuntime";
import { after, oncePerFrame } from "@/lib/dom/schedule";
import { VISUALIZATION_RUNTIME_VERSION, type VisualizationLibrary } from "@arden-hq/protocol";
import visualizationStyles from "@/features/chat/lib/visualization.css?raw";
import cornerStyles from "@/components/layout/corners.css?raw";
import chartLayoutStyles from "@/components/layout/chart-layout.css?raw";
import chartPalette from "@/design/chart-palette.css?raw";
import chartStyles from "@/components/ui/charts/charts.css?raw";
import rowStyles from "@/components/layout/row-list.css?raw";
import rowHairlines from "@/components/layout/row-hairlines.css?raw";
import layoutStyles from "@/components/layout/layout.css?raw";
import pushStyles from "@/components/layout/push.css?raw";
import reducedMotionStyles from "@/design/reduced-motion.css?raw";
import scrollStyles from "@/design/scroll.css?raw";
import tickMask from "@/design/tick.svg?inline";
import visualizationCharts from "./visualization-charts.js?raw";
import visualizationChartMarks from "./visualization-chart-marks.js?raw";
import visualizationChartAxes from "./visualization-chart-axes.js?raw";
import visualizationChartCursor from "./visualization-chart-cursor.js?raw";
import visualizationChartSvg from "./visualization-chart-svg.js?raw";
import visualizationTip from "./visualization-tip.js?raw";
import visualizationTimeline from "./visualization-timeline.js?raw";
import visualizationHistogram from "./visualization-histogram.js?raw";
import visualizationHeatmap from "./visualization-heatmap.js?raw";
import visualizationDiagram from "./visualization-diagram.js?raw";
import visualizationRuntime from "./visualization-runtime.js?raw";

const THEME_VARS = [
  "--color-bg",
  "--color-bg-main",
  "--color-surface",
  "--color-surface-soft",
  "--color-surface-sunken",
  "--color-code-bg",
  "--color-line",
  "--color-line-soft",
  "--color-line-strong",
  "--color-ink",
  "--color-ink-soft",
  "--color-on-ink",
  "--color-muted",
  "--color-faint",
  "--color-whisper",
  "--color-accent",
  "--color-accent-soft",
  "--color-accent-strong",
  "--on-accent",
  "--color-ok",
  "--color-ok-soft",
  "--color-warn",
  "--color-warn-soft",
  "--color-bad",
  "--color-bad-soft",
  "--color-info",
  "--font-sans",
  "--font-mono",
  "--r-control",
  "--r-menu",
  "--r-shell",
  "--r-row",
  "--r-floor",
  "--shadow-sm",
  "--shadow-md",
  "--shadow-pop",
  "--color-surface-1",
  "--color-surface-2",
  "--color-surface-3",
  "--color-surface-4",
  "--shadow-1",
  "--shadow-2",
  "--shadow-3",
  "--shadow-4",
  "--shadow-color",
  "--line",
  "--ink",
  "--ink-soft",
  "--type-meta",
  "--weight-medium",
  "--leading-reading",
  "--space-1",
  "--space-2",
  "--space-3",
  "--state-hover-bg",
  "--motion-snap",
  "--motion-base",
  "--motion-text-swap-ease",
  "--smooth-out"
] as const;

export const VISUALIZATION_SANDBOX = "allow-scripts";

const VISUALIZATION_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'">`;

export interface VisualizationHostContext {
  readonly reduceMotion: boolean;
  readonly theme: RootTheme;
  readonly themeVars: string;
  readonly maxHeight: number;
}

export interface BuildVisualizationDocumentOptions {
  readonly html: string;
  readonly themeVars: string;
  readonly theme?: RootTheme;
  readonly libraries: ReadonlyArray<VisualizationLibrary>;
  readonly librarySources: VisualizationLibrarySources;
  readonly fontFaces?: string;
}

export type VisualizationLibrarySources = Readonly<Partial<Record<VisualizationLibrary, string>>>;

const script = (source: string): string =>
  `<script>${source.replaceAll("</script", "<\\/script")}</script>`;

export function snapshotThemeVars(root: Element): string {
  const style = getComputedStyle(root);
  return THEME_VARS.map((name) => `${name}:${style.getPropertyValue(name).trim()}`)
    .filter((declaration) => !declaration.endsWith(":"))
    .join(";");
}

export function hostTheme(root: Element): RootTheme {
  return root.getAttribute("data-theme") === ROOT_THEME.dark ? ROOT_THEME.dark : ROOT_THEME.light;
}

export function hostContext(root: Element, maxHeight: number): VisualizationHostContext {
  return {
    theme: hostTheme(root),
    themeVars: snapshotThemeVars(root),
    maxHeight,
    reduceMotion: root.getAttribute("data-reduce-motion") === String(true)
  };
}

const chartParts = Object.fromEntries(
  Object.values(CHART_PART).map((part) => [
    part,
    chartPartAttributes({ part, stack: stackAttributes, hairlines: ROW_LIST_HAIRLINES })
  ])
);
const chartSeries = Array.from(
  { length: SERIES_COUNT },
  (_, index) => `var(--viz-series-${index + 1})`
);
const chartLayoutSource = `const chartParts = ${JSON.stringify(chartParts)};
const chartTipShell = ${JSON.stringify(chartTipShellAttributes())};
const SERIES_COLORS = ${JSON.stringify(chartSeries)};`;

export function buildSrcdoc({
  html,
  themeVars,
  theme = "light",
  libraries,
  librarySources,
  fontFaces = ""
}: BuildVisualizationDocumentOptions): string {
  const librariesSource = libraries
    .map((library) => {
      const source = librarySources[library];
      if (source === undefined) throw new Error(`Missing visualization library: ${library}`);
      return script(source);
    })
    .join("");
  const scheduleSource = `const after = ${after.toString()};
const oncePerFrame = ${oncePerFrame.toString()};`;
  const scrollFadeSource = `const scrollFade = (${createScrollFadeRuntime.toString()})(${JSON.stringify(SCROLL_FADE_OPTIONS)});`;
  return (
    `<!doctype html><html style="color-scheme:${theme}" data-visualization-runtime="${VISUALIZATION_RUNTIME_VERSION}">` +
    `<head><meta charset="utf-8">${VISUALIZATION_CSP_META}` +
    `<style>${fontFaces}:root{${themeVars};--tick-mask:url("${tickMask}")}${visualizationStyles}${chartPalette}${chartStyles}${layoutStyles}${pushStyles}${chartLayoutStyles}${cornerStyles}${rowStyles}${rowHairlines}${scrollStyles}${reducedMotionStyles}</style>${librariesSource}${script(`(() => {\n"use strict";\n${chartLayoutSource}\n${scheduleSource}\n${scrollFadeSource}\n${visualizationCharts}\n${visualizationChartMarks}\n${visualizationChartAxes}\n${visualizationChartCursor}\n${visualizationChartSvg}\n${visualizationTip}\n${visualizationTimeline}\n${visualizationHistogram}\n${visualizationHeatmap}\n${visualizationDiagram}\n${visualizationRuntime}\n})();`)}` +
    `</head><body>${html}</body></html>`
  );
}
