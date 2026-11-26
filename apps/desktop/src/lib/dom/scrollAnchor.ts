import type { ScrollAnchor } from "@/lib/dom/scrollPlan";

const ANCHOR_EDGE = { top: "top", bottom: "bottom" } as const;
const SCROLLING_OVERFLOW = new Set(["auto", "scroll"]);

function anchorSurface(root: HTMLElement, target: Element): Element {
  let surface = target;
  for (let node = target.parentElement; node && node !== root; node = node.parentElement) {
    if (SCROLLING_OVERFLOW.has(getComputedStyle(node).overflowY)) surface = node;
  }
  return surface;
}

export function captureAnchor(
  element: HTMLElement,
  root: HTMLElement,
  at: "top" | "bottom" = "top"
): ScrollAnchor {
  const viewport = element.getBoundingClientRect();
  const edge = viewport.top;
  let anchor: HTMLElement | undefined;
  const candidates = [...root.querySelectorAll<HTMLElement>("[data-scroll-key]")];
  if (at === ANCHOR_EDGE.bottom) candidates.reverse();
  for (const candidate of candidates) {
    anchor = candidate;
    const box = anchorSurface(element, candidate).getBoundingClientRect();
    if (at === ANCHOR_EDGE.bottom ? box.top < viewport.bottom : box.bottom > edge) break;
  }
  if (!anchor)
    return {
      key: undefined,
      innerId: undefined,
      edgePx: root.getBoundingClientRect().top - edge,
      find: undefined
    };
  let inner: HTMLElement | undefined;
  const messages = [...anchor.querySelectorAll<HTMLElement>("[data-id]")];
  if (at === ANCHOR_EDGE.bottom) messages.reverse();
  for (const candidate of messages) {
    const box = anchorSurface(element, candidate).getBoundingClientRect();
    if (at === ANCHOR_EDGE.bottom ? box.top < viewport.bottom : box.bottom > edge) {
      inner = candidate;
      break;
    }
  }
  return {
    key: anchor.dataset.scrollKey,
    innerId: inner?.dataset.id,
    edgePx: anchorSurface(element, inner ?? anchor).getBoundingClientRect()[at] - edge,
    ...(at === ANCHOR_EDGE.bottom ? { edge: "bottom" as const } : {}),
    find: undefined
  };
}

function anchorBox(
  element: HTMLElement,
  anchor: ScrollAnchor,
  root: HTMLElement,
  keyed: (key: string | undefined) => HTMLElement | undefined
): Element | Range | undefined {
  if (anchor.find !== undefined) return anchor.find(root);
  const inner =
    anchor.innerId === undefined
      ? undefined
      : root.querySelector(`[data-id="${CSS.escape(anchor.innerId)}"]`);
  const target = inner ?? keyed(anchor.key);
  return target ? anchorSurface(element, target) : undefined;
}

export function anchorTopOf(
  element: HTMLElement,
  anchor: ScrollAnchor,
  root: HTMLElement,
  keyed: (key: string | undefined) => HTMLElement | undefined
): number | undefined {
  const box = anchorBox(element, anchor, root, keyed);
  if (!box) return undefined;
  return (
    box.getBoundingClientRect()[anchor.edge ?? "top"] -
    element.getBoundingClientRect().top +
    element.scrollTop
  );
}
