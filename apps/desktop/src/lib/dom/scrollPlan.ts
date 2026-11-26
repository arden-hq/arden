import { scrollTailTop } from "@/lib/dom/scrollTail";
import { SPRING_SCROLL_RIVER } from "@/lib/motion/tokens";
import { type AxisAlign, PLACEMENT } from "@/lib/dom/placement";

export interface ScrollAnchor {
  readonly key: string | undefined;
  readonly innerId: string | undefined;
  readonly edgePx: number;
  readonly edge?: "bottom";
  readonly find: ((content: HTMLElement) => Element | Range | undefined) | undefined;
}

export const SCROLL_MODE_KIND = {
  following: "following",
  reading: "reading"
} as const;

export type ScrollMode =
  | { readonly kind: typeof SCROLL_MODE_KIND.following }
  | { readonly kind: typeof SCROLL_MODE_KIND.reading; readonly anchor: ScrollAnchor };

const SCROLL_EVENT_KIND = {
  userIntent: "user-intent",
  userScroll: "user-scroll",
  tailReached: "tail-reached",
  follow: "follow",
  land: "land",
  anchorLost: "anchor-lost"
} as const;

export type ScrollEvent =
  | { readonly kind: typeof SCROLL_EVENT_KIND.userIntent; readonly anchor: ScrollAnchor }
  | { readonly kind: typeof SCROLL_EVENT_KIND.userScroll; readonly anchor: ScrollAnchor }
  | { readonly kind: typeof SCROLL_EVENT_KIND.tailReached }
  | { readonly kind: typeof SCROLL_EVENT_KIND.follow }
  | { readonly kind: typeof SCROLL_EVENT_KIND.land; readonly anchor: ScrollAnchor }
  | { readonly kind: typeof SCROLL_EVENT_KIND.anchorLost; readonly anchor: ScrollAnchor };

const FOLLOWING: ScrollMode = { kind: "following" };

export function nextScrollMode(mode: ScrollMode, event: ScrollEvent): ScrollMode {
  switch (event.kind) {
    case SCROLL_EVENT_KIND.userIntent:
    case SCROLL_EVENT_KIND.land:
      return { kind: "reading", anchor: event.anchor };
    case SCROLL_EVENT_KIND.userScroll:
      if (mode.kind === SCROLL_MODE_KIND.following) return mode;
      return { kind: "reading", anchor: event.anchor };
    case SCROLL_EVENT_KIND.tailReached:
    case SCROLL_EVENT_KIND.follow:
      return FOLLOWING;
    case SCROLL_EVENT_KIND.anchorLost:
      return mode.kind === SCROLL_MODE_KIND.reading
        ? { kind: "reading", anchor: event.anchor }
        : mode;
  }
}

export interface ScrollGeometry {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly anchorTop: number | undefined;
}

export function plannedScrollTop(mode: ScrollMode, geometry: ScrollGeometry): number | undefined {
  if (mode.kind === SCROLL_MODE_KIND.following) return scrollTailTop(geometry);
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
  if (align === PLACEMENT.start) return clearancePx;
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
