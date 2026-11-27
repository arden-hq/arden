import { scrollTailTop } from "@/lib/dom/scrollTail";
import { SPRING_SCROLL_RIVER } from "@/lib/motion/tokens";
import { type AxisAlign } from "@/lib/dom/placement";

export interface ScrollAnchor {
  readonly key: string | undefined;
  readonly innerId: string | undefined;
  readonly edgePx: number;
  readonly edge?: "bottom";
  readonly find: ((content: HTMLElement) => Element | Range | undefined) | undefined;
}

export type ScrollMode =
  | { readonly kind: "following" }
  | { readonly kind: "reading"; readonly anchor: ScrollAnchor };

export type ScrollEvent =
  | { readonly kind: "user-intent"; readonly anchor: ScrollAnchor }
  | { readonly kind: "user-scroll"; readonly anchor: ScrollAnchor }
  | { readonly kind: "tail-reached" }
  | { readonly kind: "follow" }
  | { readonly kind: "land"; readonly anchor: ScrollAnchor }
  | { readonly kind: "anchor-lost"; readonly anchor: ScrollAnchor };

const FOLLOWING: ScrollMode = { kind: "following" };

export function nextScrollMode(mode: ScrollMode, event: ScrollEvent): ScrollMode {
  switch (event.kind) {
    case "user-intent":
    case "land":
      return { kind: "reading", anchor: event.anchor };
    case "user-scroll":
      if (mode.kind === "following") return mode;
      return { kind: "reading", anchor: event.anchor };
    case "tail-reached":
    case "follow":
      return FOLLOWING;
    case "anchor-lost":
      return mode.kind === "reading" ? { kind: "reading", anchor: event.anchor } : mode;
  }
}

export interface ScrollGeometry {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly anchorTop: number | undefined;
}

export function plannedScrollTop(mode: ScrollMode, geometry: ScrollGeometry): number | undefined {
  if (mode.kind === "following") return scrollTailTop(geometry);
  if (geometry.anchorTop === undefined) return undefined;
  const bottom = Math.max(0, geometry.scrollHeight - geometry.clientHeight);
  return Math.min(bottom, Math.max(0, geometry.anchorTop - mode.anchor.edgePx));
}

export function landingEdgePx({
  align,
  clientHeight,
  clearancePx,
  bottomInsetPx,
  targetHeightPx
}: {
  readonly align: AxisAlign;
  readonly clientHeight: number;
  readonly clearancePx: number;
  readonly bottomInsetPx: number;
  readonly targetHeightPx: number;
}): number {
  if (align === "start") return clearancePx;
  return clearancePx + (clientHeight - clearancePx - bottomInsetPx - targetHeightPx) / 2;
}

export interface Glide {
  readonly velocity: number;
}

export function glideStep({
  gap,
  glide,
  elapsedFrames
}: {
  readonly gap: number;
  readonly glide: Glide;
  readonly elapsedFrames: number;
}): { readonly delta: number; readonly glide: Glide | undefined } {
  const distance = Math.abs(gap);
  if (distance <= 0.5) return { delta: gap, glide: undefined };
  const velocity =
    (SPRING_SCROLL_RIVER.damping * glide.velocity + SPRING_SCROLL_RIVER.stiffness * distance) /
    SPRING_SCROLL_RIVER.mass;
  const step = Math.min(distance, Math.max(0.5, velocity * elapsedFrames));
  return {
    delta: Math.sign(gap) * step,
    glide: step >= distance ? undefined : { velocity }
  };
}
