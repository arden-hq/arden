import type { LensTerms } from "./spaceLook";
import type { Rgb } from "./spacePalette";

export interface MarkCues {
  readonly gain: number;
  readonly fringe: number;
  readonly gather: number;
  readonly blur: number;
  readonly glint: number;
  readonly light: number;
  readonly sheen: number;
  readonly sheenPos: number;
  readonly aim: readonly [number, number];
  readonly shift: readonly [number, number];
  readonly turn: readonly [number, number];
}

export interface MarkFrame {
  readonly id: number;
  readonly px: number;
  readonly width: number;
  readonly density: number;
  readonly dark: boolean;
  readonly time: number;
  readonly phase: number;
  readonly tint: Rgb;
  readonly ink: Rgb;
  readonly lens: LensTerms;
  readonly cues: MarkCues;
  readonly medium: number;
  readonly first: boolean;
}

export type MarkWorkerRequest =
  | { readonly kind: "mount"; readonly id: number; readonly canvas: OffscreenCanvas }
  | { readonly kind: "remove"; readonly id: number }
  | { readonly kind: "warm" }
  | { readonly kind: "draw"; readonly frames: readonly MarkFrame[] };
