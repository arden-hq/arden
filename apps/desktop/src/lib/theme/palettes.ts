import { notifyThemeChange } from "./themeChanges";
import { chromaForDeltaE, hexToRgb, rgbToOklch } from "./tint";

export interface AccentPalette {
  id: string;
  name: string;
  light: { accent: string; strong: string };
  dark: { accent: string; strong: string; onAccent?: string };
}

export const ACCENT_PALETTES: AccentPalette[] = [
  {
    id: "mono",
    name: "Mono",
    light: { accent: "#171717", strong: "#000000" },
    dark: { accent: "#ededed", strong: "#ffffff", onAccent: "#121214" }
  },
  {
    id: "slate",
    name: "Slate",
    light: { accent: "#475569", strong: "#334155" },
    dark: { accent: "#94a3b8", strong: "#cbd5e1", onAccent: "#121214" }
  },
  {
    id: "blue",
    name: "Blue",
    light: { accent: "#0070f3", strong: "#0060d1" },
    dark: { accent: "#3291ff", strong: "#5aa9ff", onAccent: "#121214" }
  },
  {
    id: "indigo",
    name: "Indigo",
    light: { accent: "#4f46e5", strong: "#3730a3" },
    dark: { accent: "#818cf8", strong: "#a5b4fc", onAccent: "#121214" }
  },
  {
    id: "ocean",
    name: "Ocean",
    light: { accent: "#006494", strong: "#003554" },
    dark: { accent: "#00a6fb", strong: "#5cc2ff", onAccent: "#121214" }
  },
  {
    id: "teal",
    name: "Teal",
    light: { accent: "#0a7d77", strong: "#0a6560" },
    dark: { accent: "#68d8d6", strong: "#9ceaef", onAccent: "#121214" }
  },
  {
    id: "forest",
    name: "Forest",
    light: { accent: "#3f5a41", strong: "#2b3f2d" },
    dark: { accent: "#8fb996", strong: "#a1cca5", onAccent: "#121214" }
  },
  {
    id: "sage",
    name: "Sage",
    light: { accent: "#5f6f45", strong: "#4b5837" },
    dark: { accent: "#a7b98a", strong: "#cfe1b9", onAccent: "#121214" }
  },
  {
    id: "coffee",
    name: "Coffee",
    light: { accent: "#7f5539", strong: "#634230" },
    dark: { accent: "#d3a983", strong: "#e6ccb2", onAccent: "#121214" }
  },
  {
    id: "rose",
    name: "Rose",
    light: { accent: "#c33862", strong: "#a32d52" },
    dark: { accent: "#ff8fab", strong: "#ffb3c6", onAccent: "#121214" }
  }
];

export const DEFAULT_ACCENT = "slate";

export const INSPECT_PIN_COLOURS = [
  "#168cff",
  "#a855f7",
  "#16a36a",
  "#f97316",
  "#e5484d",
  "#eab308"
] as const;
export const INSPECT_HOVER_COLOUR = "#94a3b8";
export const REDACTION_FILL = "#171717";

type Theme = "light" | "dark";
type ThemePair = Record<Theme, string>;
type TintSurface = "wash" | "bubble" | "edge" | "halo";

interface TintRule {
  lightness: number;
  ground: string;
  deltaE: number;
}

export const TINT_GROUNDS = {
  paper: { light: "#ffffff", dark: "#161618" },
  bubble: { light: "#f4f4f6", dark: "#26262b" }
} as const;

export const TINT_RULES: Record<TintSurface, Record<Theme, TintRule>> = {
  wash: {
    light: { lightness: 0.972, ground: TINT_GROUNDS.paper.light, deltaE: 5 },
    dark: { lightness: 0.214, ground: TINT_GROUNDS.paper.dark, deltaE: 5 }
  },
  bubble: {
    light: { lightness: 0.952, ground: TINT_GROUNDS.bubble.light, deltaE: 4.5 },
    dark: { lightness: 0.3, ground: TINT_GROUNDS.bubble.dark, deltaE: 6 }
  },
  edge: {
    light: { lightness: 0.9, ground: TINT_GROUNDS.bubble.light, deltaE: 9 },
    dark: { lightness: 0.34, ground: TINT_GROUNDS.bubble.dark, deltaE: 9 }
  },
  halo: {
    light: { lightness: 0.93, ground: TINT_GROUNDS.paper.light, deltaE: 9 },
    dark: { lightness: 0.3, ground: TINT_GROUNDS.paper.dark, deltaE: 10 }
  }
};

export const NEUTRAL_CHROMA = 0.01;
export const ASIDE_BUBBLE_ALPHA = 72;

export function tintPresence(lightAccent: string): number {
  const [, chroma] = rgbToOklch(hexToRgb(lightAccent));
  return Math.min(1, Math.max(0.8, chroma / 0.1));
}

export function tintOf(palette: AccentPalette, surface: TintSurface, theme: Theme): string {
  const [, lightChroma] = rgbToOklch(hexToRgb(palette.light.accent));
  const rule = TINT_RULES[surface][theme];
  const [, , hue] = rgbToOklch(hexToRgb(palette[theme].accent));
  const chroma =
    lightChroma < NEUTRAL_CHROMA
      ? 0
      : chromaForDeltaE(
          rule.lightness,
          hue,
          hexToRgb(rule.ground),
          rule.deltaE * tintPresence(palette.light.accent)
        );
  return `${rule.lightness} ${Number(chroma.toFixed(4))} ${chroma === 0 ? 0 : Number(hue.toFixed(1))}`;
}

const mix = (hex: string, pct: number) => `color-mix(in srgb, ${hex} ${pct}%, transparent)`;
const pair = (of: (theme: Theme) => string): ThemePair => ({
  light: of("light"),
  dark: of("dark")
});

export function accentTokensOf(palette: AccentPalette): Record<string, ThemePair> {
  const neutral = rgbToOklch(hexToRgb(palette.light.accent))[1] < NEUTRAL_CHROMA;
  const tint = (surface: TintSurface) =>
    pair((theme) => `oklch(${tintOf(palette, surface, theme)})`);
  return {
    "--accent": pair((theme) => palette[theme].accent),
    "--accent-soft": { light: mix(palette.light.accent, 13), dark: mix(palette.dark.accent, 16) },
    "--accent-ink": pair((theme) => palette[theme].strong),
    "--on-accent": { light: "#ffffff", dark: palette.dark.onAccent ?? "#ffffff" },
    "--accent-halo": tint("halo"),
    "--user-bubble-bg": tint("bubble"),
    "--user-bubble-border": tint("edge"),
    "--aside-user-bubble-bg": pair(
      (theme) => `oklch(${tintOf(palette, "bubble", theme)} / ${ASIDE_BUBBLE_ALPHA}%)`
    ),
    "--stage-pool-light": neutral ? { light: "transparent", dark: "transparent" } : tint("wash")
  };
}

export function accentPaletteOf(id: string): AccentPalette | undefined {
  return (
    ACCENT_PALETTES.find((x) => x.id === id) ??
    ACCENT_PALETTES.find((x) => x.id === DEFAULT_ACCENT) ??
    ACCENT_PALETTES[0]
  );
}

const STYLE_ID = "arden-accent";
const tokenCache = new Map<string, string>();

function accentCssOf(palette: AccentPalette): string {
  const cached = tokenCache.get(palette.id);
  if (cached !== undefined) return cached;
  const tokens = Object.entries(accentTokensOf(palette));
  const block = (theme: Theme) =>
    tokens.map(([name, value]) => `${name}:${value[theme]};`).join("");
  const css = `:root:root{${block("light")}}:root[data-theme="dark"]:root{${block("dark")}}`;
  tokenCache.set(palette.id, css);
  return css;
}

export function applyAccentPalette(id: string): void {
  const p = accentPaletteOf(id);
  if (p === undefined) return;
  const css = accentCssOf(p);
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ID;
    document.head.appendChild(el);
  }
  if (el.textContent === css) return;
  el.textContent = css;
  notifyThemeChange();
}
