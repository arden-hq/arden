export type Viewport = { width: number; height: number };

export const ANCHORED_POPOVER_EDGE = 16;
export const ANCHORED_POPOVER_GAP = 6;

export type PopoverPosition = {
  left: number;
  top: number;
  transformOrigin: string;
  above?: boolean;
  maxHeight?: number;
};

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function placeAnchoredPopover(
  rect: Pick<DOMRect, "left" | "top" | "bottom" | "width">,
  width: number,
  height: number,
  viewport: Viewport,
  {
    align = "start",
    gap = ANCHORED_POPOVER_GAP,
    matchAnchorWidth = false,
    keepAbove
  }: {
    align?: "start" | "end";
    gap?: number;
    keepAbove?: boolean | undefined;
    matchAnchorWidth?: boolean;
  } = {}
): PopoverPosition {
  const desiredLeft = align === "end" ? rect.left + rect.width - width : rect.left;
  const left = matchAnchorWidth
    ? rect.left
    : clamp(
        desiredLeft,
        ANCHORED_POPOVER_EDGE,
        Math.max(ANCHORED_POPOVER_EDGE, viewport.width - width - ANCHORED_POPOVER_EDGE)
      );
  const required = height + gap;
  const above =
    keepAbove ??
    (viewport.height - rect.bottom - ANCHORED_POPOVER_EDGE < required &&
      rect.top - ANCHORED_POPOVER_EDGE >= required);
  const room = above
    ? rect.top - gap - ANCHORED_POPOVER_EDGE
    : viewport.height - rect.bottom - gap - ANCHORED_POPOVER_EDGE;
  const capped = keepAbove !== undefined && height > room;
  const shown = capped ? Math.max(0, room) : height;
  const desiredTop = above ? rect.top - shown - gap : rect.bottom + gap;
  const top = clamp(
    desiredTop,
    ANCHORED_POPOVER_EDGE,
    Math.max(ANCHORED_POPOVER_EDGE, viewport.height - shown - ANCHORED_POPOVER_EDGE)
  );
  const originX = clamp(rect.left + rect.width / 2 - left, 0, width);

  return {
    left,
    top,
    transformOrigin: `${originX}px ${above ? "100%" : "0"}`,
    above,
    ...(capped ? { maxHeight: shown } : {})
  };
}
