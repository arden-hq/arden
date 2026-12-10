import { describe, expect, it } from "bun:test";
import { createAsideSizing } from "../electron/aside-window.cjs";

type Bounds = { x: number; y: number; width: number; height: number };
type Fit = "compact" | "collapsed" | "open";

const AREA: Bounds = { x: 0, y: 0, width: 1440, height: 900 };
const PAD = 16;
const OPEN_CONTENT = 300;
const COLLAPSED_CONTENT = 142;

function makeHarness() {
  const sizing = createAsideSizing();
  let bounds: Bounds = { x: 460, y: AREA.height - 76 - 16, width: 520, height: 76 };
  const cleared: boolean[] = [];
  return {
    sizing,
    bounds: () => bounds,
    bottom: () => bounds.y + bounds.height,
    cleared,
    fit: (height: number, fit: Fit, zoom = 1) => {
      const next = sizing.fit({ height, fit }, bounds, AREA, zoom);
      cleared.push(next.cleared);
      if (next.bounds !== undefined) bounds = next.bounds;
      return next;
    },
    drag: (height: number) => {
      bounds = { ...bounds, y: bounds.y + bounds.height - height, height };
      return sizing.userResized(height);
    }
  };
}

describe("aside window sizing", () => {
  it("shrinks to the collapsed content and grows back in auto mode", () => {
    const h = makeHarness();
    h.fit(OPEN_CONTENT, "open");
    expect(h.bounds().height).toBe(OPEN_CONTENT + PAD * 2);
    const bottom = h.bottom();
    for (let round = 0; round < 2; round++) {
      const collapsed = h.fit(COLLAPSED_CONTENT, "collapsed");
      expect(collapsed.minHeight).toBe(76);
      expect(h.bounds().height).toBe(COLLAPSED_CONTENT + PAD * 2);
      expect(h.bottom()).toBe(bottom);
      h.fit(OPEN_CONTENT, "open");
      expect(h.bounds().height).toBe(OPEN_CONTENT + PAD * 2);
      expect(h.bottom()).toBe(bottom);
    }
  });

  it("keeps a manual height through collapse and restores it on expand", () => {
    const h = makeHarness();
    h.fit(OPEN_CONTENT, "open");
    expect(h.drag(700)).toBe(true);
    const bottom = h.bottom();
    for (let round = 0; round < 2; round++) {
      h.fit(COLLAPSED_CONTENT, "collapsed");
      expect(h.bounds().height).toBe(COLLAPSED_CONTENT + PAD * 2);
      expect(h.bottom()).toBe(bottom);
      expect(h.sizing.isManual()).toBe(true);
      h.fit(OPEN_CONTENT, "open");
      expect(h.bounds().height).toBe(700);
      expect(h.bottom()).toBe(bottom);
    }
    expect(h.cleared).not.toContain(true);
  });

  it("ignores drags while collapsed and drops the manual height for compact", () => {
    const h = makeHarness();
    h.fit(OPEN_CONTENT, "open");
    h.drag(640);
    h.fit(COLLAPSED_CONTENT, "collapsed");
    expect(h.drag(400)).toBe(false);
    h.fit(OPEN_CONTENT, "open");
    expect(h.bounds().height).toBe(640);
    expect(h.fit(44, "compact").cleared).toBe(true);
    expect(h.bounds().height).toBe(76);
    expect(h.sizing.isManual()).toBe(false);
  });

  it("scales CSS content height by the renderer zoom factor and caps at auto max", () => {
    const h = makeHarness();
    h.fit(52, "compact", 1.2);
    expect(h.bounds().height).toBe(Math.ceil((52 + PAD * 2) * 1.2));
    expect(h.drag(110)).toBe(false);
    expect(h.sizing.isManual()).toBe(false);

    h.fit(297, "open", 1.1);
    expect(h.bounds().height).toBe(Math.ceil((297 + PAD * 2) * 1.1));

    h.fit(458, "open", 1.2);
    expect(h.bounds().height).toBe(560);
  });
});
