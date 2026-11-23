import { describe, expect, test } from "bun:test";
import { placeAnchoredPopover } from "@/components/ui/popoverPlacement";
import { calculateTooltipPlacement } from "@/components/ui/tooltipPlacement";

const viewport = { width: 1000, height: 600 };
const trigger = (top: number, left = 400) => ({
  top,
  bottom: top + 30,
  left,
  right: left + 100,
  width: 100,
  height: 30
});

describe("one flip rule for anchored panels", () => {
  test("a popover near the bottom edge opens above its trigger", () => {
    const placed = placeAnchoredPopover(trigger(540), 240, 200, viewport);
    expect(placed.above).toBe(true);
    expect(placed.top + 200).toBeLessThanOrEqual(540);
  });

  test("a popover that fits on neither side takes the side with more room", () => {
    expect(placeAnchoredPopover(trigger(380), 240, 500, viewport).above).toBe(true);
    expect(placeAnchoredPopover(trigger(180), 240, 500, viewport).above).toBe(false);
  });

  test("a tooltip follows the same rule on both axes", () => {
    const small = { width: 200, height: 40 };
    const at = (
      preferredSide: "top" | "bottom" | "left" | "right",
      top: number,
      left: number,
      size = small
    ) =>
      calculateTooltipPlacement({
        preferredSide,
        trigger: trigger(top, left),
        tooltip: size,
        viewport,
        gap: 6,
        safeMargin: 8
      }).side;
    expect(at("bottom", 560, 400)).toBe("top");
    expect(at("top", 10, 400)).toBe("bottom");
    expect(at("right", 300, 880)).toBe("left");
    expect(at("left", 300, 20)).toBe("right");
    expect(at("bottom", 300, 400)).toBe("bottom");
    expect(at("bottom", 250, 400, { width: 200, height: 400 })).toBe("bottom");
    expect(at("right", 300, 400, { width: 700, height: 40 })).toBe("right");
  });
});
