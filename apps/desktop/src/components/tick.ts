import type { IconSvgElement } from "@hugeicons/react";
import tickSvg from "@/design/tick.svg?raw";

export const TICK_PATH = /\sd="([^"]+)"/.exec(tickSvg)?.[1];
if (TICK_PATH === undefined) throw new Error("design/tick.svg has no path");

export const TICK_GLYPH: IconSvgElement = [
  [
    "path",
    {
      d: TICK_PATH,
      stroke: "currentColor",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      strokeWidth: "1.5",
      key: "0"
    }
  ]
];
