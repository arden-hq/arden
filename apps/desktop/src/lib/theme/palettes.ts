import { notifyThemeChange } from "./themeChanges";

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

const STYLE_ID = "arden-accent";
const mix = (hex: string, pct: number) => `color-mix(in srgb, ${hex} ${pct}%, transparent)`;

export function applyAccentPalette(id: string): void {
  const p =
    ACCENT_PALETTES.find((x) => x.id === id) ??
    ACCENT_PALETTES.find((x) => x.id === DEFAULT_ACCENT) ??
    ACCENT_PALETTES[0];
  if (p === undefined) return;
  const css =
    `:root:root{--accent:${p.light.accent};--accent-soft:${mix(p.light.accent, 13)};` +
    `--accent-ink:${p.light.strong};--on-accent:#ffffff;}` +
    `:root[data-theme="dark"]:root{--accent:${p.dark.accent};--accent-soft:${mix(p.dark.accent, 16)};` +
    `--accent-ink:${p.dark.strong};--on-accent:${p.dark.onAccent ?? "#ffffff"};}`;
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
