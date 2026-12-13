import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { castMode, CAST_MODE, createScreencast } from "../electron/browser-screencast.cjs";
import { wakeTab } from "../electron/browser-residency.ts";
import type { BrowserTab as MainBrowserTab } from "../electron/browser-tab.cjs";
import { BrowserViewSync } from "../electron/browser-view-sync.cjs";
import { captureBrowserStill } from "../electron/browser-capture.cjs";
import { createBrowserViews } from "../electron/browser-views.cjs";
import {
  agentInBrowserTab,
  agentUsesTab,
  openPages,
  tabStatus
} from "../src/domain/browser/openPages";
import {
  browserPreviewGroups,
  EMPTY_PREVIEW_SELECTION,
  previewTarget,
  reconcilePreviewSelection
} from "../src/features/browser/lib/previewSelection";

function makePublicTab(overrides: Partial<BrowserTab> & { tab_ref: string }): BrowserTab {
  return {
    profile_ref: "default",
    title: "Example",
    url: "https://example.com",
    loading: false,
    sleeping: false,
    favicon_url: null,
    selected: false,
    ownership: "agent",
    revision: 0,
    session_ref: "s1",
    agent_active: false,
    agent_action: null,
    agent_activity_sequence: 1,
    agent_activity_at: 1000,
    agent_released_at: 1000,
    agent_pointer: null,
    permission_request: null,
    ...overrides
  };
}

function makeMainTab(overrides: Partial<MainBrowserTab> & { id: string }): MainBrowserTab {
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

describe("browser activity and preview selection", () => {
  test("running non-browser session does not mark idle browser tabs active", () => {
    const idleTab = makePublicTab({
      tab_ref: "t1",
      session_ref: "s1",
      agent_active: false,
      agent_activity_sequence: 3,
      agent_activity_at: 1000,
      agent_released_at: 1200
    });
    const groups = browserPreviewGroups({
      tabs: [idleTab],
      sessions: [],
      agentSessionIds: new Set(["s1"])
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.lifecycle).toBe("settled");
  });

  test("follow mode moves from idle tab A to newly active tab B", () => {
    const tabA = makePublicTab({
      tab_ref: "t1",
      agent_active: false,
      agent_activity_sequence: 1,
      agent_activity_at: 1000
    });
    const tabB = makePublicTab({
      tab_ref: "t2",
      agent_active: true,
      agent_activity_sequence: 2,
      agent_activity_at: 2000
    });
    const firstGroups = browserPreviewGroups({
      tabs: [tabA],
      sessions: [],
      agentSessionIds: new Set(["s1"])
    });
    const initial = reconcilePreviewSelection({
      selection: EMPTY_PREVIEW_SELECTION,
      groups: firstGroups
    });
    expect(previewTarget({ selection: initial, groups: firstGroups })?.tab_ref).toBe("t1");

    const nextGroups = browserPreviewGroups({
      tabs: [tabA, tabB],
      sessions: [],
      agentSessionIds: new Set(["s1"])
    });
    const followed = reconcilePreviewSelection({ selection: initial, groups: nextGroups });
    expect(previewTarget({ selection: followed, groups: nextGroups })?.tab_ref).toBe("t2");
  });

  test("agentInBrowserTab respects active flag and release linger window", () => {
    const released = makePublicTab({
      tab_ref: "t1",
      agent_active: false,
      agent_released_at: 10_000
    });
    expect(agentInBrowserTab(released, 11_000, 2_500)).toBe(true);
    expect(agentInBrowserTab(released, 13_000, 2_500)).toBe(false);
    expect(agentUsesTab(released)).toBe(false);

    const active = makePublicTab({ tab_ref: "t2", agent_active: true, agent_action: "Clicking" });
    expect(agentUsesTab(active)).toBe(true);
    const summary = openPages([active, released]);
    expect(summary?.browsing).toBe(true);
    expect(summary?.label).toBe("2");

    expect(tabStatus(makePublicTab({ tab_ref: "e", load_error: "ERR_NAME_NOT_RESOLVED" }))).toEqual(
      { kind: "error", message: "ERR_NAME_NOT_RESOLVED" }
    );
    expect(tabStatus(makePublicTab({ tab_ref: "s", sleeping: true }))).toEqual({
      kind: "sleeping"
    });
    expect(tabStatus(active)).toEqual({ kind: "working", action: "Clicking" });
    expect(tabStatus(makePublicTab({ tab_ref: "l", loading: true }))).toEqual({ kind: "loading" });
    expect(tabStatus(makePublicTab({ tab_ref: "u", ownership: "user" }))).toEqual({
      kind: "user"
    });
    expect(tabStatus(released)).toEqual({ kind: "idle" });
  });
});

describe("browser perf and residency invariants", () => {
  test("castMode skips card screencast when tab is already visible in pane", () => {
    expect(
      castMode({
        hasPage: true,
        presented: true,
        isPreviewTab: true,
        agentActive: true,
        visibleInPane: true
      })
    ).toBe(CAST_MODE.none);
  });

  test("BrowserViewSync does not emit state or touch unrelated tabs during pane resize", () => {
    let emissions = 0;
    let untouchedPlaces = 0;
    let activePlaces = 0;
    const tabs = new Map<string, MainBrowserTab>();
    for (let i = 0; i < 18; i += 1) {
      const id = `t${i}`;
      tabs.set(
        id,
        makeMainTab({
          id,
          surface: {
            place: () => {
              if (id === "t0") activePlaces += 1;
              else untouchedPlaces += 1;
            },
            park: () => undefined,
            destroy: () => undefined
          }
        })
      );
    }
    const sync = new BrowserViewSync({
      tabs,
      emit: () => {
        emissions += 1;
      },
      wake: () => undefined,
      onPreviewFrame: () => undefined,
      cursorOverlay: null
    });

    for (let width = 400; width < 460; width += 1) {
      sync.setPlacements([
        {
          surface: "pane",
          tab_ref: "t0",
          rect: { x: 200, y: 40, width, height: 600 },
          radius: 14,
          scale: 1,
          visible: true
        }
      ]);
    }
    expect(emissions).toBe(1);
    expect(activePlaces).toBe(60);
    expect(untouchedPlaces).toBe(0);
  });

  test("wakeTab tears down failed mount, preserves sleeping page, and records loadError", async () => {
    const page = {
      url: "https://example.com/page",
      title: "Example",
      entries: [],
      index: 0
    };
    const tab = makeMainTab({ id: "t1", sleeping: page });
    let unmounted = 0;
    let failed = false;
    try {
      await wakeTab(tab, {
        emit: () => undefined,
        mount: () => ({
          isDestroyed: () => false,
          navigationHistory: { restore: () => Promise.resolve() }
        }),
        unmount: () => {
          unmounted += 1;
        },
        load: () => Promise.reject(new Error("offline")),
        isAlive: () => true
      });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(unmounted).toBe(1);
    expect(tab.guest).toBeNull();
    expect(tab.sleeping).toEqual(page);
    expect(tab.loadError).toBe("offline");
  });

  test("createScreencast acknowledges every burst frame immediately while throttling delivery", async () => {
    const acks: number[] = [];
    const delivered: string[] = [];
    let startParams: Record<string, unknown> | undefined;
    const cdp = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      attach: () => undefined,
      sendCommand: async (method: string, params?: Record<string, unknown>) => {
        if (method === "Page.startScreencast") startParams = params;
        if (method === "Page.screencastFrameAck" && typeof params?.sessionId === "number") {
          acks.push(params.sessionId);
        }
        return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 }, data: "seed" };
      }
    });
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      debugger: cdp
    });
    const screencast = createScreencast({
      onFrame: (frame) => delivered.push(frame.data)
    });
    screencast.start("t1", contents, CAST_MODE.card);
    expect(startParams).toEqual({
      format: "jpeg",
      quality: 60,
      maxWidth: 560,
      maxHeight: 420,
      everyNthFrame: 1
    });
    cdp.emit("message", {}, "Page.screencastFrame", { sessionId: 1, data: "f1" });
    cdp.emit("message", {}, "Page.screencastFrame", { sessionId: 2, data: "f2" });
    cdp.emit("message", {}, "Page.screencastFrame", { sessionId: 3, data: "f3" });
    expect(acks).toEqual([1, 2, 3]);
    expect(delivered).toEqual(["f1"]);
    await new Promise((resolve) => setTimeout(resolve, 55));
    expect(delivered).toEqual(["f1", "f3"]);
    screencast.stop("t1");
  });

  test("createScreencast defers load seeds on stop-loading, in-page nav, and dom-ready, skips on live frame, and cleans listeners", async () => {
    let captures = 0;
    const cdp = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      attach: () => undefined,
      sendCommand: async (method: string) => {
        if (method === "Page.captureScreenshot") captures += 1;
        return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 }, data: "seed" };
      }
    });
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      debugger: cdp
    });
    const screencast = createScreencast({ onFrame: () => {} });
    screencast.start("t1", contents, CAST_MODE.card);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const initialCaptures = captures;

    contents.emit("did-stop-loading");
    expect(captures).toBe(initialCaptures);
    cdp.emit("message", {}, "Page.screencastFrame", { sessionId: 10, data: "live" });
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(captures).toBe(initialCaptures);

    contents.emit("did-navigate-in-page");
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(captures).toBe(initialCaptures + 1);

    contents.emit("dom-ready");
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(captures).toBe(initialCaptures + 2);

    screencast.stop("t1");
    expect(contents.listenerCount("did-stop-loading")).toBe(0);
    expect(contents.listenerCount("did-navigate-in-page")).toBe(0);
    expect(contents.listenerCount("dom-ready")).toBe(0);
  });

  test("BrowserViewSync keeps viewScale intact when hiding pane for freeze", () => {
    const tab = makeMainTab({
      id: "t1",
      surface: {
        place: () => undefined,
        park: () => undefined,
        destroy: () => undefined
      }
    });
    const sync = new BrowserViewSync({
      tabs: new Map([["t1", tab]]),
      emit: () => undefined,
      wake: () => undefined,
      onPreviewFrame: () => undefined,
      cursorOverlay: null
    });

    sync.setPlacements([
      {
        surface: "pane",
        tab_ref: "t1",
        rect: { x: 100, y: 56, width: 520, height: 800 },
        radius: 14,
        scale: 0.54,
        visible: true
      }
    ]);
    expect(tab.viewScale).toBeCloseTo(0.54, 4);

    sync.setPlacements([
      {
        surface: "pane",
        tab_ref: "t1",
        rect: { x: 100, y: 56, width: 520, height: 800 },
        radius: 14,
        scale: 0.54,
        visible: false
      }
    ]);
    expect(tab.viewScale).toBeCloseTo(0.54, 4);
  });

  test("the browser page uses a composited clip with square top and rounded bottom corners", () => {
    const instances: FakeView[] = [];
    class FakeView {
      bounds = { x: 0, y: 0, width: 0, height: 0 };
      radius = 0;
      backgroundBlur: number | undefined;
      visible = true;
      children: FakeView[] = [];
      constructor() {
        instances.push(this);
      }
      addChildView(child: FakeView) {
        this.children.push(child);
      }
      removeChildView(child: FakeView) {
        this.children = this.children.filter((item) => item !== child);
      }
      setBounds(next: { x: number; y: number; width: number; height: number }) {
        this.bounds = { ...next };
      }
      setBackgroundBlur(next: number) {
        this.backgroundBlur = next;
      }
      setBorderRadius(next: number) {
        this.radius = next;
      }
      setVisible(next: boolean) {
        this.visible = next;
      }
    }
    class FakeWebContentsView extends FakeView {
      webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        enableDeviceEmulation: () => undefined,
        disableDeviceEmulation: () => undefined,
        close: () => undefined
      });
    }

    const views = createBrowserViews({
      View: FakeView,
      WebContentsView: FakeWebContentsView
    });
    const surface = views.create({});
    surface.place({
      surface: "pane",
      bounds: { x: 792, y: 56, width: 520, height: 816 },
      radius: 14,
      scale: 1,
      visible: true
    });

    const webView = instances[0];
    const clipView = instances[1];
    const roundView = instances[2];
    expect(clipView?.bounds).toEqual({ x: 792, y: 56, width: 520, height: 816 });
    expect(clipView?.radius).toBe(0);
    expect(roundView?.bounds).toEqual({ x: 0, y: -14, width: 520, height: 830 });
    expect(roundView?.backgroundBlur).toBe(0);
    expect(roundView?.radius).toBe(14);
    expect(webView?.bounds).toEqual({ x: 0, y: 14, width: 520, height: 816 });
    expect(webView?.radius).toBe(0);
  });

  test("captureBrowserStill returns non-empty capture regardless of zoom rounding and rejects empty images", async () => {
    const ok = await captureBrowserStill(
      {
        capturePage: async () => ({
          isEmpty: () => false,
          getSize: () => ({ width: 1600, height: 1400 }),
          toJPEG: () => Buffer.from("jpeg-bytes")
        })
      },
      { signal: new AbortController().signal }
    );
    expect(ok).toEqual({
      data_url: `data:image/jpeg;base64,${Buffer.from("jpeg-bytes").toString("base64")}`,
      width: 1600,
      height: 1400
    });

    await expect(
      captureBrowserStill(
        {
          capturePage: async () => ({
            isEmpty: () => true,
            getSize: () => ({ width: 0, height: 0 }),
            toJPEG: () => Buffer.alloc(0)
          })
        },
        { signal: new AbortController().signal }
      )
    ).rejects.toThrow("Empty browser snapshot");
  });

  test("run-scoped engagement keeps browser status and viewport overlay active between tool calls", () => {
    const idleTab = makePublicTab({
      tab_ref: "t-engaged",
      session_ref: "s1",
      ownership: "agent",
      agent_active: false,
      agent_activity_sequence: 2
    });
    expect(tabStatus(idleTab, false)).toEqual({ kind: "idle" });
    expect(tabStatus(idleTab, true)).toEqual({ kind: "working", action: "Working" });

    const groups = browserPreviewGroups({
      tabs: [idleTab],
      sessions: [],
      agentSessionIds: new Set(["s1"]),
      engagedTabRefs: new Set(["t-engaged"])
    });
    expect(groups[0]?.lifecycle).toBe("active");

    const shown: Array<{ tabRef: string; pointer: unknown; label: string }> = [];
    let hides = 0;
    const mainTab = makeMainTab({
      id: "t-engaged",
      ownership: "agent",
      agentActive: false,
      agentPointer: null,
      agentAction: null,
      surface: {
        place: () => undefined,
        park: () => undefined,
        destroy: () => undefined
      }
    });
    const sync = new BrowserViewSync({
      tabs: new Map([["t-engaged", mainTab]]),
      emit: () => undefined,
      wake: () => undefined,
      onPreviewFrame: () => undefined,
      cursorOverlay: {
        prepareForDrive: () => undefined,
        show: (target) =>
          shown.push({ tabRef: target.tabRef, pointer: target.pointer, label: target.label }),
        hide: () => {
          hides += 1;
        }
      }
    });

    sync.setPlacements([
      {
        surface: "pane",
        tab_ref: "t-engaged",
        rect: { x: 100, y: 56, width: 600, height: 700 },
        radius: 14,
        scale: 1,
        visible: true,
        agent_working: true
      }
    ]);
    expect(shown).toEqual([{ tabRef: "t-engaged", pointer: null, label: "Working" }]);

    sync.setPlacements([
      {
        surface: "pane",
        tab_ref: "t-engaged",
        rect: { x: 100, y: 56, width: 600, height: 700 },
        radius: 14,
        scale: 1,
        visible: true,
        agent_working: false
      }
    ]);
    expect(hides).toBeGreaterThan(0);
  });
});
