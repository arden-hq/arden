import { flipsToOpposite } from "@/components/ui/flipSide";
import { PLACEMENT } from "@/lib/dom/placement";

export type TooltipSide =
  | typeof PLACEMENT.top
  | typeof PLACEMENT.bottom
  | typeof PLACEMENT.left
  | typeof PLACEMENT.right;

export interface TooltipRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

export interface TooltipSize {
  width: number;
  height: number;
}

export interface TooltipViewport {
  width: number;
  height: number;
}

export interface TooltipPlacement {
  side: TooltipSide;
  top: number;
  left: number;
}

export type TooltipAlign = "center" | "start" | "end";

const clamp = (value: number, min: number, max: number) => {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
};

export function calculateTooltipPlacement({
  preferredSide,
  trigger,
  tooltip,
  viewport,
  gap,
  safeMargin,
  align = "center"
}: {
  preferredSide: TooltipSide;
  trigger: TooltipRect;
  tooltip: TooltipSize;
  viewport: TooltipViewport;
  gap: number;
  safeMargin: number;
  align?: TooltipAlign;
}): TooltipPlacement {
  let side = preferredSide;
  const room = {
    top: trigger.top - gap - safeMargin,
    bottom: viewport.height - trigger.bottom - gap - safeMargin,
    left: trigger.left - gap - safeMargin,
    right: viewport.width - trigger.right - gap - safeMargin
  };

  if (preferredSide === PLACEMENT.top || preferredSide === PLACEMENT.bottom) {
    const opposite = preferredSide === PLACEMENT.top ? "bottom" : "top";
    if (flipsToOpposite(tooltip.height, room[preferredSide], room[opposite])) side = opposite;
  } else {
    const opposite = preferredSide === PLACEMENT.left ? "right" : "left";
    if (flipsToOpposite(tooltip.width, room[preferredSide], room[opposite])) side = opposite;
  }

  const cx = trigger.left + trigger.width / 2;
  const cy = trigger.top + trigger.height / 2;
  let top: number;
  let left: number;

  const alongX = {
    start: trigger.left,
    center: cx - tooltip.width / 2,
    end: trigger.left + trigger.width - tooltip.width
  }[align];
  const alongY = {
    start: trigger.top,
    center: cy - tooltip.height / 2,
    end: trigger.top + trigger.height - tooltip.height
  }[align];

  if (side === PLACEMENT.top) {
    top = trigger.top - gap - tooltip.height;
    left = alongX;
  } else if (side === PLACEMENT.bottom) {
    top = trigger.bottom + gap;
    left = alongX;
  } else if (side === PLACEMENT.left) {
    top = alongY;
    left = trigger.left - gap - tooltip.width;
  } else {
    top = alongY;
    left = trigger.right + gap;
  }

  return {
    side,
    top: clamp(top, safeMargin, viewport.height - tooltip.height - safeMargin),
    left: clamp(left, safeMargin, viewport.width - tooltip.width - safeMargin)
  };
}
