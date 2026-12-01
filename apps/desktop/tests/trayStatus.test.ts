import { describe, expect, it } from "bun:test";
import { buildTrayWorkItems, resolveTrayIconState, trayTooltip } from "../electron/tray-icons.cjs";

describe("Option 2 menu bar status", () => {
  it("resolves idle, working, needs-you, listening, and combined states cleanly", () => {
    expect(
      resolveTrayIconState({ workingCount: 0, needsYouCount: 0, listening: false, muted: false })
    ).toBe("idle");
    expect(
      resolveTrayIconState({ workingCount: 2, needsYouCount: 0, listening: false, muted: false })
    ).toBe("working");
    expect(
      resolveTrayIconState({ workingCount: 2, needsYouCount: 1, listening: false, muted: false })
    ).toBe("needs-you");
    expect(
      resolveTrayIconState({ workingCount: 0, needsYouCount: 0, listening: true, muted: false })
    ).toBe("listening");
    expect(
      resolveTrayIconState({ workingCount: 0, needsYouCount: 1, listening: true, muted: false })
    ).toBe("listening-needs-you");
    expect(
      resolveTrayIconState({ workingCount: 1, needsYouCount: 0, listening: true, muted: true })
    ).toBe("working");
  });

  it("builds flush text-only Needs you and Working menu sections with no icons", () => {
    const opened: string[] = [];
    const items = buildTrayWorkItems(
      {
        needsYou: [{ id: "s1", name: "Job search", detail: "Send email to Marta?" }],
        working: [
          { id: "s2", name: "Lisbon trip", detail: "Checking baggage rules" },
          { id: "s1", name: "Job search", detail: "Duplicate should be skipped" }
        ]
      },
      (id) => opened.push(id)
    );

    expect(items.map((item) => item.label ?? item.type)).toEqual([
      "Needs you",
      "Job search — Send email to Marta?",
      "Working",
      "Lisbon trip — Checking baggage rules",
      "separator"
    ]);
    expect(items.every((item) => item.icon === undefined)).toBe(true);
    const first = items[1];
    const second = items[3];
    if (first?.click) Reflect.apply(first.click, undefined, []);
    if (second?.click) Reflect.apply(second.click, undefined, []);
    expect(opened).toEqual(["s1", "s2"]);
  });

  it("formats concise tooltips from active work and Aside listening state", () => {
    expect(
      trayTooltip({ work: { needsYou: [], working: [] }, asideState: "off", muted: false })
    ).toBe("Arden");
    expect(
      trayTooltip({
        work: { needsYou: [{ id: "1", name: "Job" }], working: [{ id: "2", name: "Trip" }] },
        asideState: "listening",
        muted: false
      })
    ).toBe("Arden — 1 needs you, 1 working, Listening");
  });
});
