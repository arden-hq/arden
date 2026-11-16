import { describe, expect, test } from "bun:test";
import { flipsToOpposite } from "@/components/ui/flipSide";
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
  test.each([
    // need, room, opposite room, flips
    [200, 300, 500, false], // fits: stays, even with more room opposite
    [200, 100, 400, true], // no room, opposite has more
    [200, 100, 150, true], // fits on neither side: takes the larger one
    [200, 100, 100, false], // equal room: stays
    [200, 100, 50, false] // opposite is worse: stays
  ])("need %i, room %i, opposite %i -> %p", (need, room, opposite, flips) => {
    expect(flipsToOpposite(need, room, opposite)).toBe(flips);
  });

  test("a popover near the bottom edge opens above its trigger", () => {
    const placed = placeAnchoredPopover(trigger(540), 240, 200, viewport);
    expect(placed.above).toBe(true);
    expect(placed.top + 200).toBeLessThanOrEqual(540);
  });

  test("a popover with room below stays below", () => {
    const placed = placeAnchoredPopover(trigger(100), 240, 200, viewport);
    expect(placed.above).toBe(false);
    expect(placed.top).toBeGreaterThanOrEqual(130);
  });

  test("a popover that fits on neither side takes the side with more room", () => {
    expect(placeAnchoredPopover(trigger(380), 240, 500, viewport).above).toBe(true);
    expect(placeAnchoredPopover(trigger(180), 240, 500, viewport).above).toBe(false);
  });

  test("a popover keeps the side it opened on", () => {
    expect(placeAnchoredPopover(trigger(100), 240, 200, viewport, { keepAbove: true }).above).toBe(
      true
    );
  });

  test("a tooltip follows the same rule on both axes", () => {
    const size = { width: 200, height: 40 };
    const at = (preferredSide: "top" | "bottom" | "left" | "right", top: number, left: number) =>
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
  });
});
