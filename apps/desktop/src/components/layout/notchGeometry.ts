import { EASE_OUT, MOTION, cubicBezierCss } from "@/lib/motion/tokens";
import "./notch-shape.css";

export const OPEN_WIDTH = 400;

export const CHAT_WIDTH = 480;

export const WING = 30;

export const NOTCH_TILE = 76;

export const SMALL_TILE = 40;

export const MARK = 16;

export const INSET = 16;

export const GAP = 6;

export const HALO = 36;

export const CLOSED_CORNERS = { top: 6, bottom: 14, idleBottom: 12 } as const;

export const OPEN_CORNERS = { top: 19, bottom: 24 } as const;

export const NUDGE = { wing: 4, height: 3, idleWidth: 6, idleHeight: 2 } as const;

export const TILE_CORNERS = { mark: MARK / 2, tile: 16, small: 11 } as const;

export const LEAVE_SHIFT = 6;

export const ARRIVE_SHIFT = 8;

export const SWAP_SCALE = 0.96;

export const GROWN = 0.8;

export const GROWN_PX = 6;

export const GROW_MAX_MS = 450;

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly radius: number;
}

export interface Flight {
  in: { readonly key: string; readonly from: Box; readonly small: number } | undefined;
  out: { readonly key: string; readonly start: Box; to: Box | undefined } | undefined;
}

export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export const mixBox = (a: Box, b: Box, t: number): Box => ({
  x: mix(a.x, b.x, t),
  y: mix(a.y, b.y, t),
  size: mix(a.size, b.size, t),
  radius: mix(a.radius, b.radius, t)
});

export const unit = (value: number): number => Math.max(0, Math.min(1, value));

export const smooth = (from: number, to: number, value: number): number => {
  const t = unit((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

export const AT_ONCE = { duration: MOTION.reduced } as const;

export const EASE = cubicBezierCss(EASE_OUT);

export const GRACE_MS = 80;

export function placeTile(tile: HTMLElement, box: Box, opacity: number): void {
  const scale = box.size / NOTCH_TILE;
  tile.style.transform = `translate(${box.x}px, ${box.y}px) scale(${scale})`;
  tile.style.borderRadius = `${box.radius / scale}px`;
  tile.style.opacity = String(opacity);
}

export function notchOutline(
  centre: number,
  width: number,
  height: number,
  top: number,
  bottom: number
): string {
  const left = centre - width / 2;
  const right = centre + width / 2;
  const t = Math.min(top, height / 2);
  const b = Math.min(bottom, height - t, width / 2);
  return `path("M ${left - t} 0 Q ${left} 0 ${left} ${t} L ${left} ${height - b} Q ${left} ${height} ${left + b} ${height} L ${right - b} ${height} Q ${right} ${height} ${right} ${height - b} L ${right} ${t} Q ${right} 0 ${right + t} 0 Z")`;
}
