import type { AxisAlign, BlockEdge } from "@/lib/dom/placement";
import type { LandCommand } from "@/lib/dom/scrollEngineTypes";
import { SPRING_SCROLL_RIVER } from "@/lib/motion/tokens";

export type AnchorEdge = BlockEdge;

export function scrollTailTop(scroller: {
  readonly scrollHeight: number;
  readonly clientHeight: number;
}): number {
  return Math.max(0, scroller.scrollHeight - 1 - scroller.clientHeight);
}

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
      return mode.kind === "following" ? mode : { kind: "reading", anchor: event.anchor };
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

function landingEdgePx({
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
  return { delta: Math.sign(gap) * step, glide: step >= distance ? undefined : { velocity } };
}

const SCROLLING_OVERFLOW = new Set(["auto", "scroll"]);

function anchorSurface(root: HTMLElement, target: Element): Element {
  let surface = target;
  for (let node = target.parentElement; node && node !== root; node = node.parentElement) {
    if (
      node.scrollHeight > node.clientHeight &&
      SCROLLING_OVERFLOW.has(getComputedStyle(node).overflowY)
    )
      surface = node;
  }
  return surface;
}

function isHiddenAnchor(root: HTMLElement, target: Element): boolean {
  const rect = target.getBoundingClientRect();
  if (rect.height > 0) return false;
  if (rect.width > 0) return true;
  for (let node: Element | null = target; node !== null; node = node.parentElement) {
    if (node instanceof HTMLElement && node.style.display === "none") return true;
    if (getComputedStyle(node).display === "none") return true;
    if (node === root) break;
  }
  return false;
}

export function captureAnchor(
  element: HTMLElement,
  root: HTMLElement,
  at: AnchorEdge = "top"
): ScrollAnchor {
  const viewport = element.getBoundingClientRect();
  const edge = viewport.top;
  const findFirst = (nodes: HTMLElement[]) => {
    if (at === "bottom") nodes.reverse();
    let last: HTMLElement | undefined;
    for (const candidate of nodes) {
      if (isHiddenAnchor(root, candidate)) continue;
      last = candidate;
      const box = anchorSurface(element, candidate).getBoundingClientRect();
      if (at === "bottom" ? box.top < viewport.bottom : box.bottom > edge) return candidate;
    }
    return last;
  };
  const anchor = findFirst([...root.querySelectorAll<HTMLElement>("[data-scroll-key]")]);
  if (!anchor)
    return {
      key: undefined,
      innerId: undefined,
      edgePx: root.getBoundingClientRect().top - edge,
      find: undefined
    };
  let inner: HTMLElement | undefined;
  const messages = [...anchor.querySelectorAll<HTMLElement>("[data-id]")];
  if (at === "bottom") messages.reverse();
  for (const candidate of messages) {
    if (isHiddenAnchor(root, candidate)) continue;
    const box = anchorSurface(element, candidate).getBoundingClientRect();
    if (at === "bottom" ? box.top < viewport.bottom : box.bottom > edge) {
      inner = candidate;
      break;
    }
  }
  return {
    key: anchor.dataset.scrollKey,
    innerId: inner?.dataset.id,
    edgePx: anchorSurface(element, inner ?? anchor).getBoundingClientRect()[at] - edge,
    ...(at === "bottom" ? { edge: "bottom" } : {}),
    find: undefined
  };
}

export function anchorTopOf(
  element: HTMLElement,
  anchor: ScrollAnchor,
  root: HTMLElement,
  keyed: (key: string | undefined) => HTMLElement | undefined
): number | undefined {
  let box: Element | Range | undefined;
  if (anchor.find !== undefined) {
    box = anchor.find(root);
  } else {
    const inner =
      anchor.innerId === undefined
        ? undefined
        : root.querySelector(`[data-id="${CSS.escape(anchor.innerId)}"]`);
    const target = inner ?? keyed(anchor.key);
    box = target ? anchorSurface(element, target) : undefined;
  }
  if (!box) return undefined;
  if (box instanceof Element && isHiddenAnchor(root, box)) return undefined;
  return (
    box.getBoundingClientRect()[anchor.edge ?? "top"] -
    element.getBoundingClientRect().top +
    element.scrollTop
  );
}

export function landingAnchor(
  element: HTMLElement,
  command: LandCommand,
  box: Element | Range,
  find: LandCommand["find"]
): ScrollAnchor {
  const style = getComputedStyle(element);
  return {
    key: command.key,
    innerId: undefined,
    find,
    edgePx: landingEdgePx({
      align: command.align,
      clientHeight: element.clientHeight,
      clearancePx: Number.parseFloat(style.scrollPaddingTop) || 0,
      bottomInsetPx: Number.parseFloat(style.getPropertyValue("--chat-bottom-h")) || 0,
      targetHeightPx: box.getBoundingClientRect().height
    })
  };
}
