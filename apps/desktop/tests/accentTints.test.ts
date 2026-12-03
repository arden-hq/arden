import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCENT_PALETTES,
  DEFAULT_ACCENT,
  TINT_GROUNDS,
  accentTokensOf
} from "@/lib/theme/palettes";
import { deltaE2000, hexToRgb, oklchToRgb } from "@/lib/theme/tint";

const baseCss = readFileSync(join(import.meta.dir, "../src/design/base.css"), "utf8")
  .replace(/\s+/g, " ")
  .replace(/\(\s+/g, "(")
  .replace(/\s+\)/g, ")");

function rgbOf(token: string) {
  const match = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)/.exec(token);
  if (match === null) throw new Error(`not an oklch colour: ${token}`);
  return oklchToRgb([Number(match[1]), Number(match[2]), Number(match[3])]);
}

const washDistance = (id: string, theme: "light" | "dark") => {
  const palette = ACCENT_PALETTES.find((p) => p.id === id);
  if (palette === undefined) throw new Error(id);
  const wash = accentTokensOf(palette)["--stage-pool-light"]?.[theme] ?? "";
  return deltaE2000(rgbOf(wash), hexToRgb(TINT_GROUNDS.paper[theme]));
};

describe("accent tints", () => {
  test("Mono has no stage pool", () => {
    const mono = ACCENT_PALETTES.find((p) => p.id === "mono");
    if (mono === undefined) throw new Error("mono");
    expect(accentTokensOf(mono)["--stage-pool-light"]).toEqual({
      light: "transparent",
      dark: "transparent"
    });
  });

  test("vivid palettes wash the stage equally loud in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      const distances = ["blue", "indigo", "ocean", "rose"].map((id) => washDistance(id, theme));
      expect(Math.max(...distances) - Math.min(...distances)).toBeLessThan(0.3);
    }
  });

  test("base.css defaults match the default palette before JS runs", () => {
    const palette = ACCENT_PALETTES.find((p) => p.id === DEFAULT_ACCENT);
    if (palette === undefined) throw new Error(DEFAULT_ACCENT);
    for (const [name, value] of Object.entries(accentTokensOf(palette))) {
      expect(baseCss).toContain(`${name}: light-dark(${value.light}, ${value.dark});`);
    }
  });
});
