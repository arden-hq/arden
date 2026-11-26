import { CSS_POSITION } from "@/lib/dom/cssValues";
interface BoxSides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface GapStrip {
  axis: GapStripAxis;
  size: number;
  rect: DOMRect;
}

export const GAP_STRIP_AXIS = { row: "row", column: "column" } as const;
type GapStripAxis = (typeof GAP_STRIP_AXIS)[keyof typeof GAP_STRIP_AXIS];

export interface ElementMetrics {
  rect: DOMRect;
  padding: BoxSides;
  margin: BoxSides;
  borderRadius: string;
  gap: GapStrip[];
}

function paddingSides(cs: CSSStyleDeclaration): BoxSides {
  return {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0
  };
}

function marginSides(cs: CSSStyleDeclaration): BoxSides {
  return {
    top: parseFloat(cs.marginTop) || 0,
    right: parseFloat(cs.marginRight) || 0,
    bottom: parseFloat(cs.marginBottom) || 0,
    left: parseFloat(cs.marginLeft) || 0
  };
}

const GAP_DISPLAYS = new Set(["flex", "inline-flex", "grid", "inline-grid"]);

function computeGapStrips(el: Element, display: string): GapStrip[] {
  if (!GAP_DISPLAYS.has(display)) return [];
  const rects = Array.from(el.children).flatMap((child) => {
    const cs = getComputedStyle(child);
    if (
      child.hasAttribute("data-inspect-ui") ||
      cs.position === CSS_POSITION.absolute ||
      cs.position === CSS_POSITION.fixed
    )
      return [];
    const rect = child.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? [rect] : [];
  });
  if (rects.length < 2) return [];
  const sameRow = Math.max(...rects.map((r) => r.top)) < Math.min(...rects.map((r) => r.bottom));
  const sameColumn = Math.max(...rects.map((r) => r.left)) < Math.min(...rects.map((r) => r.right));
  if (sameRow === sameColumn) return [];
  const sorted = rects.sort((a, b) => (sameRow ? a.left - b.left : a.top - b.top));
  return sorted.slice(1).flatMap((b, index): GapStrip[] => {
    const a = sorted[index];
    if (a === undefined) return [];
    const size = sameRow ? b.left - a.right : b.top - a.bottom;
    if (size <= 0) return [];
    if (sameRow) {
      const top = Math.max(a.top, b.top);
      return [
        {
          axis: "row",
          size,
          rect: new DOMRect(a.right, top, size, Math.min(a.bottom, b.bottom) - top)
        }
      ];
    }
    const left = Math.max(a.left, b.left);
    return [
      {
        axis: "column",
        size,
        rect: new DOMRect(left, a.bottom, Math.min(a.right, b.right) - left, size)
      }
    ];
  });
}

export function measureElement(el: Element): ElementMetrics {
  const cs = getComputedStyle(el);
  const display = cs.display;
  return {
    rect: el.getBoundingClientRect(),
    padding: paddingSides(cs),
    margin: marginSides(cs),
    borderRadius: cs.borderRadius,
    gap: computeGapStrips(el, display)
  };
}
