import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  computePosition,
  flip,
  offset,
  platform as domPlatform,
  shift,
  type Platform,
  type VirtualElement
} from "@floating-ui/dom";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function makeVirtualRect(top: number, left: number, width = 100, height = 30): VirtualElement {
  return {
    getBoundingClientRect: () => ({
      top,
      bottom: top + height,
      left,
      right: left + width,
      width,
      height,
      x: left,
      y: top
    })
  };
}

function makePlatform(
  viewport: { width: number; height: number },
  size: { width: number; height: number }
): Platform {
  return {
    ...domPlatform,
    getElementRects: ({ reference }) => {
      const rect = reference.getBoundingClientRect();
      return {
        reference: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        floating: { x: 0, y: 0, width: size.width, height: size.height }
      };
    },
    getClippingRect: () => ({ x: 0, y: 0, width: viewport.width, height: viewport.height }),
    getDimensions: () => size
  };
}

describe("floating-ui flip rule for anchored panels and tooltips", () => {
  const viewport = { width: 1000, height: 600 };

  test("a popover near the bottom edge flips above its trigger", async () => {
    const floating = document.createElement("div");
    const result = await computePosition(makeVirtualRect(540, 400), floating, {
      strategy: "fixed",
      placement: "bottom-start",
      platform: makePlatform(viewport, { width: 240, height: 200 }),
      middleware: [offset(6), flip({ padding: 16, fallbackStrategy: "bestFit" }), shift({ padding: 16 })]
    });
    expect(result.placement.startsWith("top")).toBe(true);
    expect(result.y + 200).toBeLessThanOrEqual(540);
  });

  test("a popover that fits on neither side takes the side with more room", async () => {
    const floating = document.createElement("div");
    const above = await computePosition(makeVirtualRect(380, 400), floating, {
      strategy: "fixed",
      placement: "bottom-start",
      platform: makePlatform(viewport, { width: 240, height: 500 }),
      middleware: [offset(6), flip({ padding: 16, fallbackStrategy: "bestFit" })]
    });
    const below = await computePosition(makeVirtualRect(180, 400), floating, {
      strategy: "fixed",
      placement: "bottom-start",
      platform: makePlatform(viewport, { width: 240, height: 500 }),
      middleware: [offset(6), flip({ padding: 16, fallbackStrategy: "bestFit" })]
    });
    expect(above.placement.startsWith("top")).toBe(true);
    expect(below.placement.startsWith("bottom")).toBe(true);
  });

  test("a tooltip flips on both axes when near viewport edges", async () => {
    const floating = document.createElement("div");
    const at = async (placement: "top" | "bottom" | "left" | "right", top: number, left: number) => {
      const result = await computePosition(makeVirtualRect(top, left), floating, {
        strategy: "fixed",
        placement,
        platform: makePlatform(viewport, { width: 200, height: 40 }),
        middleware: [offset(6), flip({ padding: 8, fallbackStrategy: "bestFit" })]
      });
      return result.placement;
    };
    expect(await at("bottom", 560, 400)).toBe("top");
    expect(await at("top", 10, 400)).toBe("bottom");
    expect(await at("right", 300, 880)).toBe("left");
    expect(await at("left", 300, 20)).toBe("right");
    expect(await at("bottom", 300, 400)).toBe("bottom");
  });
});
