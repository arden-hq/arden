import type { Rgb } from "./spacePalette";

const FLOW_SPEED: readonly number[] = [0, 0.85, 0.06, 0, 0];

export function sheenSweep(time: number): number {
  return (time * 0.5) % 1;
}

export function flowSpeed(weights: readonly number[]): number {
  return FLOW_SPEED.reduce((sum, speed, index) => sum + speed * (weights[index] ?? 0), 0);
}

export const LENS_KEYS = ["zoom", "split", "sharp"] as const;

export function approach(value: number, target: number, ease: number): number {
  const next = value + (target - value) * ease;
  return Math.abs(target - next) < 0.002 ? target : next;
}

export function approachRgb(from: Rgb | undefined, to: Rgb, ease: number): Rgb {
  if (from === undefined) return to;
  return from.every((value, index) => Math.abs((to[index] ?? 0) - value) < 0.002)
    ? to
    : blend(from, to, ease);
}

export function blend(from: Rgb | undefined, to: Rgb, ease: number): Rgb {
  if (from === undefined) return to;
  return [
    from[0] + (to[0] - from[0]) * ease,
    from[1] + (to[1] - from[1]) * ease,
    from[2] + (to[2] - from[2]) * ease
  ];
}
