export interface SpotGeometry {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
  readonly px: number;
  readonly py: number;
}

const PAD = 6;
const GAP = 12;
const EDGE = 8;

export function spotGeometry(
  target: DOMRect,
  radius: number,
  popover: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  railRight?: number
): SpotGeometry {
  const hole = {
    x: target.left - PAD,
    y: target.top - PAD,
    w: target.width + PAD * 2,
    h: target.height + PAD * 2
  };
  const r = Math.min(radius + PAD, hole.h / 2);
  if (railRight !== undefined) {
    const nearBottom = hole.y + popover.height > viewport.height - EDGE;
    const py = nearBottom ? hole.y + hole.h - popover.height : hole.y;
    return {
      ...hole,
      r,
      px: Math.max(EDGE, Math.min(railRight + GAP, viewport.width - popover.width - EDGE)),
      py: Math.min(Math.max(EDGE, py), viewport.height - popover.height - EDGE)
    };
  }
  const low = hole.y + hole.h > viewport.height * 0.8 && hole.h < viewport.height * 0.5;
  const besideX = low ? hole.x : hole.x + hole.w + GAP;
  const flippedX = low ? viewport.width - EDGE - popover.width : hole.x - GAP - popover.width;
  const px = besideX + popover.width > viewport.width - EDGE ? flippedX : besideX;
  const aboveOrBeside = low ? hole.y - GAP - popover.height : hole.y;
  const py = aboveOrBeside < EDGE ? hole.y + hole.h + GAP : aboveOrBeside;
  return {
    ...hole,
    r,
    px: Math.max(EDGE, px),
    py: Math.min(Math.max(EDGE, py), viewport.height - popover.height - EDGE)
  };
}

export function collapsedAt(geometry: SpotGeometry): SpotGeometry {
  return {
    ...geometry,
    x: geometry.x + geometry.w / 2,
    y: geometry.y + geometry.h / 2,
    w: 0,
    h: 0,
    r: 0
  };
}

export function openedOut(
  geometry: SpotGeometry,
  viewport: { readonly width: number; readonly height: number }
): SpotGeometry {
  return {
    ...geometry,
    x: -viewport.width,
    y: -viewport.height,
    w: viewport.width * 3,
    h: viewport.height * 3,
    r: 0
  };
}

export function mixGeometry(from: SpotGeometry, to: SpotGeometry, k: number): SpotGeometry {
  const mix = (a: number, b: number) => a + (b - a) * k;
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    w: mix(from.w, to.w),
    h: mix(from.h, to.h),
    r: mix(from.r, to.r),
    px: mix(from.px, to.px),
    py: mix(from.py, to.py)
  };
}
