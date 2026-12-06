const { resolvePlacements, parsePlacements, visiblePanes } = require("./browser-placements.ts");
const { CAST_MODE, createScreencast, castMode } = require("./browser-screencast.cjs");
const { captureBrowserPane, captureBrowserStill } = require("./browser-capture.cjs");

const STILL_TIMEOUT_MS = 1500;

/** @typedef {import("./browser-tab.cjs").BrowserTab} BrowserTab */
/** @typedef {{ data_url: string, width: number, height: number }} Still */

class BrowserViewSync {
  /**
   * @param {{
   *   tabs: Map<string, BrowserTab>,
   *   emit: () => void,
   *   wake: (tabRef: string) => Promise<void> | undefined,
   *   onPreviewFrame: (frame: import("./browser-screencast.cjs").PreviewFrame) => void,
   *   cursorOverlay: Pick<import("./browser-cursor-overlay.ts").CursorOverlay, "show" | "hide" | "prepareForDrive"> | null,
   * }} options
   */
  constructor({ tabs, emit, wake, onPreviewFrame, cursorOverlay }) {
    this._tabs = tabs;
    this._emit = emit;
    this._wake = wake;
    this._cursorOverlay = cursorOverlay;
    this._screencast = createScreencast({ onFrame: onPreviewFrame });
    /** @type {string | null} */
    this._previewTab = null;
    this._presented = true;
    /** @type {Map<string, import("./browser-placements.ts").ViewPlacement>} */
    this._placements = new Map();
    /** @type {Map<string, { result: Promise<Still | null>, signal: AbortSignal }>} */
    this._stillsTaking = new Map();
  }

  /** @param {unknown} placements @param {number} [zoom] the renderer's page zoom factor */
  setPlacements(placements, zoom = 1) {
    const before = this.paneState();
    const previous = this._placements;
    const next = resolvePlacements(parsePlacements(placements), zoom);
    this._placements = next;
    const touched = new Set([...previous.keys(), ...next.keys()]);
    for (const tabId of touched) {
      const tab = this._tabs.get(tabId);
      if (!tab) continue;
      const prev = previous.get(tabId);
      const curr = next.get(tabId);
      if (samePlacement(prev, curr)) continue;
      this._placeTab(tab);
      this.syncStream(tab);
      this.syncThrottling(tab);
      if (tab.sleeping && curr?.visible) {
        void this._wake(tab.id)?.catch(() => undefined);
      }
    }
    const after = this.paneState();
    this.syncCursor();
    if (before.visible !== after.visible) this._emit();
  }

  hidePlacements() {
    this.setPlacements([]);
    this.setPreviewTab(null);
  }

  /** @param {unknown} tabRef */
  setPreviewTab(tabRef) {
    const next = typeof tabRef === "string" && this._tabs.has(tabRef) ? tabRef : null;
    const previous = this._previewTab;
    if (next === previous) return;
    this._previewTab = next;
    const before = previous === null ? undefined : this._tabs.get(previous);
    if (before) this.syncCast(before);
    const after = next === null ? undefined : this._tabs.get(next);
    if (after) this.syncCast(after);
    if (after?.sleeping) void this._wake(after.id)?.catch(() => undefined);
  }

  /** @param {boolean} presented */
  setPresented(presented) {
    if (this._presented === presented) return;
    this._presented = presented;
    for (const tab of this._tabs.values()) this.syncCast(tab);
    this.syncCursor();
  }

  /** @param {BrowserTab} tab */
  syncCast(tab) {
    this.syncStream(tab);
    this.syncThrottling(tab);
    this._placeTab(tab);
  }

  /** @param {BrowserTab} tab */
  syncStream(tab) {
    const contents = tab.guest;
    const hasPage = !!tab.surface && !!contents && !contents.isDestroyed();
    const mode = castMode({
      hasPage,
      presented: this._presented,
      isPreviewTab: this._previewTab === tab.id,
      agentActive: tab.agentActive,
      visibleInPane: this._placements.get(tab.id)?.visible === true
    });
    if (mode === CAST_MODE.none || !contents) this._screencast.stop(tab.id);
    else this._screencast.start(tab.id, contents, mode);
  }

  /** @param {BrowserTab} tab */
  syncThrottling(tab) {
    const contents = tab.guest;
    if (!contents || contents.isDestroyed()) return;
    const free =
      !tab.loadedOnce ||
      tab.agentActive ||
      this._placements.get(tab.id)?.agentWorking === true ||
      (this._presented && this._previewTab === tab.id) ||
      this._stillsTaking.get(tab.id)?.signal.aborted === false;
    contents.setBackgroundThrottling?.(!free);
  }

  syncCursor() {
    const overlay = this._cursorOverlay;
    if (!overlay) return;
    if (!this._presented) {
      overlay.hide();
      return;
    }
    for (const [tabRef, placement] of visiblePanes(this._placements)) {
      const tab = this._tabs.get(tabRef);
      if (!tab?.surface || tab.sleeping || tab.ownership !== "agent") continue;
      overlay.prepareForDrive();
      if (!tab.agentActive && placement.agentWorking !== true) continue;
      overlay.show({
        tabRef,
        bounds: placement.bounds,
        scale: placement.scale,
        radius: placement.radius,
        pointer: tab.agentActive ? tab.agentPointer : null,
        label: tab.agentAction ?? "Working"
      });
      return;
    }
    overlay.hide();
  }

  paneState() {
    const first = visiblePanes(this._placements).next();
    if (!first.done) return { visible: true, bounds: { ...first.value[1].bounds } };
    return { visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } };
  }

  /** @param {string} tabRef @returns {Promise<Still | null>} */
  captureStill(tabRef) {
    const existing = this._stillsTaking.get(tabRef);
    if (existing) return existing.result;
    const tab = this._tabs.get(tabRef);
    const contents = tab?.guest;
    if (!contents || contents.isDestroyed()) return Promise.resolve(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STILL_TIMEOUT_MS);
    const operation = captureBrowserStill(contents, {
      signal: controller.signal
    });
    const capture = operation
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer);
        if (this._stillsTaking.get(tabRef) === reservation) this._stillsTaking.delete(tabRef);
        if (tab) this.syncThrottling(tab);
      });
    const reservation = { result: capture, signal: controller.signal };
    this._stillsTaking.set(tabRef, reservation);
    if (tab) this.syncThrottling(tab);
    return capture;
  }

  /** @returns {Promise<{ image: import("electron").NativeImage, bounds: { x: number, y: number, width: number, height: number } } | null>} */
  async capturePane() {
    return captureBrowserPane(this._placements, this._tabs);
  }

  /** @param {string} tabRef */
  stopCast(tabRef) {
    this._screencast.stop(tabRef);
  }

  /** @param {string} tabRef */
  forget(tabRef) {
    this._placements.delete(tabRef);
    if (this._previewTab === tabRef) this._previewTab = null;
  }

  dispose() {
    this._placements.clear();
    this._cursorOverlay?.hide();
  }

  /** @param {BrowserTab} tab */
  _placeTab(tab) {
    if (!this._presented) return;
    const placement = this._placements.get(tab.id) ?? null;
    if (placement?.visible) {
      tab.viewScale = placement.scale;
      tab.surface?.place(placement);
    } else if (this._previewTab === tab.id) {
      tab.viewScale = 1;
      tab.surface?.park();
    } else {
      tab.surface?.place(placement);
    }
  }
}

/**
 * @param {import("./browser-placements.ts").ViewPlacement | undefined} a
 * @param {import("./browser-placements.ts").ViewPlacement | undefined} b
 */
function samePlacement(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.visible === b.visible &&
    Boolean(a.agentWorking) === Boolean(b.agentWorking) &&
    a.radius === b.radius &&
    a.scale === b.scale &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height
  );
}

module.exports = { BrowserViewSync };
