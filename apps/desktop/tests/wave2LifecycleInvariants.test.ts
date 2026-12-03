import { describe, expect, test } from "bun:test";
import type { BrowserTab } from "../electron/browser-tab.cjs";
import { residentTabs, wakeTab } from "../electron/browser-residency.ts";

function makeTab(overrides: Partial<BrowserTab> & { id: string }): BrowserTab {
  return {
    profileId: "default",
    sessionId: "s1",
    lastAgentSessionId: "s1",
    directScope: { kind: "home" },
    guest: null,
    surface: null,
    selected: false,
    ownership: "agent",
    revision: 0,
    openerTabId: null,
    faviconUrl: null,
    agentActive: false,
    agentAction: null,
    agentActivitySequence: 0,
    agentActivityAt: 0,
    agentReleasedAt: 0,
    agentPointer: null,
    agentPointerSequence: 0,
    viewScale: 1,
    loadedOnce: false,
    localRoot: null,
    localPdf: false,
    sleeping: null,
    waking: null,
    lastUsedAt: 0,
    loads: 0,
    loadError: null,
    permissionRequest: null,
    onceGrant: null,
    cardShop: null,
    ...overrides
  };
}

describe("Wave 2 lifecycle invariants", () => {
  test("wakeTab skips mount when the tab was closed during its microtask yield", async () => {
    const alive = new Set(["t1"]);
    let mounted = false;
    const tab = makeTab({
      id: "t1",
      sleeping: {
        url: "https://example.com",
        title: "Example",
        entries: [],
        index: 0
      }
    });
    const promise = wakeTab(tab, {
      emit: () => undefined,
      mount: () => {
        mounted = true;
        throw new Error("should not mount");
      },
      load: () => Promise.resolve(),
      isAlive: () => alive.has("t1")
    });
    alive.delete("t1");
    await promise;
    expect(mounted).toBe(false);
    expect(tab.waking).toBeNull();
  });

  test("residentTabs protects every tab id in the shown set", () => {
    const tabs = [
      makeTab({ id: "selected" }),
      makeTab({ id: "placed" }),
      makeTab({ id: "preview" }),
      makeTab({ id: "hidden" })
    ];
    const result = residentTabs(tabs, new Set(["selected", "placed", "preview"]));
    expect(result.map((entry) => [entry.id, entry.shown])).toEqual([
      ["selected", true],
      ["placed", true],
      ["preview", true],
      ["hidden", false]
    ]);
  });
});
