import type { LensTerms } from "./spaceLook";
import type { Rgb } from "./spacePalette";

export const MARK_BLEED = 1.4;
export const MARK_LENS_REACH = (0.62 * MARK_BLEED) / 1.1;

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

export const MARK_WORKER_REQUEST_KIND = {
  remove: "remove",
  draw: "draw",
  mount: "mount",
  warm: "warm"
} as const;

export type MarkWorkerRequest =
  | {
      readonly kind: typeof MARK_WORKER_REQUEST_KIND.mount;
      readonly id: number;
      readonly canvas: OffscreenCanvas;
    }
  | { readonly kind: typeof MARK_WORKER_REQUEST_KIND.remove; readonly id: number }
  | { readonly kind: typeof MARK_WORKER_REQUEST_KIND.warm }
  | { readonly kind: typeof MARK_WORKER_REQUEST_KIND.draw; readonly frames: readonly MarkFrame[] };
