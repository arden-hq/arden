import type { SpaceMarkColour } from "@arden-hq/protocol/spaces";

export type Rgb = readonly [number, number, number];

interface PastelPair {
  readonly dark: Rgb;
  readonly light: Rgb;
}

const rgb = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16) / 255,
  Number.parseInt(hex.slice(3, 5), 16) / 255,
  Number.parseInt(hex.slice(5, 7), 16) / 255
];

const pair = (dark: string, light: string): PastelPair => ({ dark: rgb(dark), light: rgb(light) });

const PASTELS = {
  peach: pair("#FFD6A5", "#EEBC94"),
  butter: pair("#FCEFA6", "#D3C17E"),
  mint: pair("#BDEFC8", "#86C79A"),
  aqua: pair("#A9E7EA", "#77C2C8"),
  sky: pair("#B5D2FF", "#89AEEC"),
  lavender: pair("#CDC0FF", "#A794EA"),
  orchid: pair("#F2C8F2", "#D298D3")
} as const;

const SPACE_HUES: readonly PastelPair[] = Object.values(PASTELS);

const COLOURS: Record<SpaceMarkColour, PastelPair> = {
  ...PASTELS,
  mono: pair("#FFFFFF", "#1E1E21")
};

export function colourPair(colour: SpaceMarkColour): PastelPair {
  return COLOURS[colour];
}

export const STOPPED_GREY: PastelPair = { dark: [0.8, 0.8, 0.82], light: [0.62, 0.62, 0.64] };

export function keySeed(key: string): number {
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
  return hash >>> 0;
}

const assigned = new Map<string, PastelPair>();

export function spaceHue(key: string): PastelPair {
  const known = assigned.get(key);
  if (known) return known;
  const used = new Set(assigned.values());
  let index = keySeed(`${key}#hue`) % SPACE_HUES.length;
  for (let step = 0; step < SPACE_HUES.length; step++) {
    const candidate = SPACE_HUES[(index + step) % SPACE_HUES.length];
    if (candidate && !used.has(candidate)) {
      index = (index + step) % SPACE_HUES.length;
      break;
    }
  }
  const hue = SPACE_HUES[index] ?? pair("#B5D2FF", "#89AEEC");
  assigned.set(key, hue);
  return hue;
}

/** A Space's own colour as it reads on a dark ground, for words and marks drawn beside its mark. */
export function spaceTint(key: string, colour: SpaceMarkColour | null): string {
  const [r, g, b] = (colour === null ? spaceHue(key) : colourPair(colour)).dark;
  return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
}
