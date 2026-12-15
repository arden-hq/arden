import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { loadPrefs, persistPrefs } from "@/stores/prefs";
import type { OnboardingStep } from "@/stores/pref-types";

const { createWindowBounds } = await import("../electron/window-bounds.cjs");
const { createOnboardingWindowMode } = await import("../electron/main-window.cjs");

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const tempDirs: string[] = [];

function makeUserData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arden-onb-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  localStorage.clear();
});

function makeScreen() {
  const area = { x: 0, y: 0, width: 1728, height: 1117 };
  return {
    getAllDisplays: () => [{ workArea: area }],
    getPrimaryDisplay: () => ({ workArea: area })
  };
}

class FakeWindow {
  bounds: { x: number; y: number; width: number; height: number };
  minSize: [number, number];
  resizable: boolean;
  maximizable: boolean;
  fullScreenable: boolean;
  maximized = false;
  fullScreen = false;
  centeredCount = 0;
  buttonPosition: { x: number; y: number } | null;
  destroyed = false;
  listeners = new Map<string, Array<() => void>>();
  onceListeners = new Map<string, Array<() => void>>();

  constructor(options: {
    readonly x?: number;
    readonly y?: number;
    readonly width: number;
    readonly height: number;
    readonly minWidth: number;
    readonly minHeight: number;
    readonly resizable: boolean;
    readonly maximizable: boolean;
    readonly fullscreenable: boolean;
    readonly trafficLightPosition: { readonly x: number; readonly y: number };
  }) {
    this.bounds = {
      x: options.x ?? 100,
      y: options.y ?? 100,
      width: options.width,
      height: options.height
    };
    this.minSize = [options.minWidth, options.minHeight];
    this.resizable = options.resizable;
    this.maximizable = options.maximizable;
    this.fullScreenable = options.fullscreenable;
    this.buttonPosition = { ...options.trafficLightPosition };
  }

  on(event: string, handler: () => void) {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
    return this;
  }

  once(event: string, handler: () => void) {
    const list = this.onceListeners.get(event) ?? [];
    list.push(handler);
    this.onceListeners.set(event, list);
    return this;
  }

  emit(event: string) {
    for (const fn of this.listeners.get(event) ?? []) fn();
    const ones = this.onceListeners.get(event) ?? [];
    this.onceListeners.delete(event);
    for (const fn of ones) fn();
  }

  isDestroyed = () => this.destroyed;
  isMinimized = () => false;
  isMaximized = () => this.maximized;
  isFullScreen = () => this.fullScreen;
  maximize = () => {
    this.maximized = true;
  };
  unmaximize = () => {
    this.maximized = false;
  };
  setFullScreen = (next: boolean) => {
    if (!next && this.fullScreen) return;
    this.fullScreen = next;
  };
  center = () => {
    this.centeredCount += 1;
  };
  getNormalBounds = () => ({ ...this.bounds });
  setMinimumSize = (width: number, height: number) => {
    this.minSize = [width, height];
  };
  setResizable = (value: boolean) => {
    this.resizable = value;
  };
  setMaximizable = (value: boolean) => {
    this.maximizable = value;
  };
  setFullScreenable = (value: boolean) => {
    this.fullScreenable = value;
  };
  setSize = (width: number, height: number) => {
    this.bounds = { ...this.bounds, width, height };
  };
  setBounds = (next: { x: number; y: number; width: number; height: number }) => {
    this.bounds = { ...next };
  };
  setWindowButtonPosition = (pos: { x: number; y: number } | null) => {
    this.buttonPosition = pos;
  };
}

function makeController(userDataDir: string) {
  const windowBounds = createWindowBounds({
    app: { getPath: () => userDataDir },
    screen: makeScreen()
  });
  const mode = createOnboardingWindowMode({ userDataDir, windowBounds });
  const win = new FakeWindow(mode.initialWindowOptions());
  if (mode.isActive()) win.center();
  windowBounds.attach(win);
  return { mode, win, windowBounds };
}

describe("standalone onboarding window lifecycle", () => {
  test("fresh profile opens centered at 792x536, persists across restart, and expands on finish without corrupting saved bounds", () => {
    const userData = makeUserData();
    const first = makeController(userData);

    expect(first.win.bounds.width).toBe(792);
    expect(first.win.bounds.height).toBe(536);
    expect(first.win.resizable).toBe(false);
    expect(first.win.centeredCount).toBe(1);
    expect(first.mode.trafficLights().inset).toEqual({ x: 16, y: 16 });

    first.win.emit("close");
    expect(fs.existsSync(path.join(userData, "window-bounds.json"))).toBe(false);

    first.mode.set(true, first.win);
    const relaunched = makeController(userData);
    expect(relaunched.win.bounds.width).toBe(792);
    expect(relaunched.win.bounds.height).toBe(536);
    expect(relaunched.win.resizable).toBe(false);

    relaunched.mode.set(false, relaunched.win);
    expect(relaunched.win.bounds.width).toBe(1320);
    expect(relaunched.win.bounds.height).toBe(880);
    expect(relaunched.win.resizable).toBe(true);
    expect(relaunched.win.minSize).toEqual([980, 660]);
    expect(relaunched.win.buttonPosition).toEqual({ x: 18, y: 19 });
    expect(relaunched.mode.trafficLights().inset).toEqual({ x: 18, y: 19 });
  });

  test("existing profile with saved maximized bounds opens full workspace and restores maximized after exiting onboarding", () => {
    const userData = makeUserData();
    fs.writeFileSync(
      path.join(userData, "window-bounds.json"),
      JSON.stringify({ x: 120, y: 80, width: 1440, height: 900, maximized: true })
    );

    const existing = makeController(userData);
    expect(existing.win.bounds).toEqual({ x: 120, y: 80, width: 1440, height: 900 });
    expect(existing.win.resizable).toBe(true);
    expect(existing.mode.trafficLights().inset).toEqual({ x: 18, y: 19 });

    existing.mode.set(true, existing.win);
    existing.win.emit("ready-to-show");
    expect(existing.win.maximized).toBe(false);
    expect(existing.win.bounds.width).toBe(792);

    existing.mode.set(false, existing.win);
    expect(existing.win.bounds).toEqual({ x: 120, y: 80, width: 1440, height: 900 });
    expect(existing.win.maximized).toBe(true);
  });

  test("existing profile with Local Storage but missing bounds file opens in full workspace mode", () => {
    const userData = makeUserData();
    fs.mkdirSync(path.join(userData, "Local Storage"));

    const existing = makeController(userData);
    expect(existing.win.bounds.width).toBe(1320);
    expect(existing.win.bounds.height).toBe(880);
    expect(existing.win.resizable).toBe(true);
  });

  test("entering onboarding mode from fullscreen waits for leave-full-screen before applying compact bounds", () => {
    const userData = makeUserData();
    fs.mkdirSync(path.join(userData, "Local Storage"));

    const existing = makeController(userData);
    existing.win.fullScreen = true;

    existing.mode.set(true, existing.win);
    expect(existing.win.bounds.width).toBe(1320);

    existing.win.fullScreen = false;
    existing.win.emit("leave-full-screen");
    expect(existing.win.bounds.width).toBe(792);
    expect(existing.win.bounds.height).toBe(536);
    expect(existing.win.resizable).toBe(false);
  });
});

describe("onboarding step persistence and legacy migration", () => {
  test("fresh prefs start on intro and persist access across reload", () => {
    localStorage.clear();
    const initial = loadPrefs();
    expect(initial.onboarding).toBe("intro");

    persistPrefs({ ...initial, onboarding: "access" });
    expect(loadPrefs().onboarding).toBe("access");
  });

  test("legacy onboarding steps map cleanly to the 3-step flow", () => {
    const base = loadPrefs();
    const cases: ReadonlyArray<readonly [string, OnboardingStep]> = [
      ["privacy", "intro"],
      ["chatgpt", "model"],
      ["models", "access"],
      ["mac", "access"],
      ["permissions", "access"],
      ["appearance", "connections"],
      ["space", "kickoff"]
    ];
    for (const [legacy, expected] of cases) {
      localStorage.setItem(
        "arden.desktop.prefs",
        JSON.stringify({ ...base, prefsVersion: 15, onboarding: legacy })
      );
      expect(loadPrefs().onboarding).toBe(expected);
    }
  });
});
