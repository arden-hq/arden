const fs = require("node:fs");
const path = require("node:path");
const { writeAtomicSync } = require("./vendor/std.cjs");
const { parseJsonText } = require("./api-response.cjs");

const SAVE_DELAY_MS = 1000;
const WINDOW_SIZE = { width: 1320, height: 880, minWidth: 980, minHeight: 660 };
const MIN_VISIBLE = { width: 120, height: 40 };

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** @typedef {Rect & { maximized: boolean }} SavedBounds */

/** @param {unknown} value @returns {value is number} */
const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

/** @param {unknown} stored @returns {SavedBounds | null} */
function decodeBounds(stored) {
  if (typeof stored !== "object" || stored === null) return null;
  const x = Reflect.get(stored, "x");
  const y = Reflect.get(stored, "y");
  const width = Reflect.get(stored, "width");
  const height = Reflect.get(stored, "height");
  const maximized = Reflect.get(stored, "maximized");
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height))
    return null;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height, maximized: maximized === true };
}

/**
 * @param {SavedBounds} saved
 * @param {{ workAreas: Rect[], primary: Rect, min: { width: number, height: number } }} options
 * @returns {{ width: number, height: number, x?: number, y?: number }}
 */
function openingBounds(saved, { workAreas, primary, min }) {
  const strip = { x: saved.x, y: saved.y, width: saved.width, height: MIN_VISIBLE.height };
  const home = workAreas.find((area) => {
    const width = Math.min(strip.x + strip.width, area.x + area.width) - Math.max(strip.x, area.x);
    const height =
      Math.min(strip.y + strip.height, area.y + area.height) - Math.max(strip.y, area.y);
    return width >= MIN_VISIBLE.width && height >= MIN_VISIBLE.height;
  });
  const fit = home ?? primary;
  const size = {
    width: Math.round(Math.max(min.width, Math.min(saved.width, fit.width))),
    height: Math.round(Math.max(min.height, Math.min(saved.height, fit.height)))
  };
  if (!home) return size;
  const x = Math.min(Math.max(saved.x, home.x), home.x + home.width - size.width);
  const y = Math.min(Math.max(saved.y, home.y), home.y + home.height - size.height);
  return { ...size, x: Math.round(Math.max(home.x, x)), y: Math.round(Math.max(home.y, y)) };
}

/**
 * @typedef {{
 *   once: (event: "ready-to-show", listener: () => void) => unknown,
 *   on: ((event: "resize", listener: () => void) => unknown)
 *     & ((event: "move", listener: () => void) => unknown)
 *     & ((event: "maximize", listener: () => void) => unknown)
 *     & ((event: "unmaximize", listener: () => void) => unknown)
 *     & ((event: "close", listener: () => void) => unknown),
 *   isDestroyed: () => boolean,
 *   isMinimized: () => boolean,
 *   isFullScreen: () => boolean,
 *   isMaximized: () => boolean,
 *   getNormalBounds: () => Rect,
 *   maximize: () => void,
 * }} BoundsWindow
 */

/**
 * @param {{
 *   app: Pick<import("electron").App, "getPath">,
 *   screen: { getAllDisplays: () => ReadonlyArray<{ workArea: Rect }>, getPrimaryDisplay: () => { workArea: Rect } }
 * }} options
 */
function createWindowBounds({ app, screen }) {
  const file = path.join(app.getPath("userData"), "window-bounds.json");
  /** @type {SavedBounds | null} */
  let saved = null;
  let suspended = false;
  try {
    saved = decodeBounds(parseJsonText(fs.readFileSync(file, "utf8")));
  } catch {}

  return {
    hasSaved() {
      return saved !== null;
    },

    /** @param {boolean} next */
    setSuspended(next) {
      suspended = next;
    },

    /**
     * @returns {{ width: number, height: number, minWidth: number, minHeight: number, x?: number, y?: number, maximized: boolean }}
     */
    initial() {
      const limits = { minWidth: WINDOW_SIZE.minWidth, minHeight: WINDOW_SIZE.minHeight };
      if (saved === null)
        return {
          width: WINDOW_SIZE.width,
          height: WINDOW_SIZE.height,
          ...limits,
          maximized: false
        };
      return {
        ...openingBounds(saved, {
          workAreas: screen.getAllDisplays().map((display) => display.workArea),
          primary: screen.getPrimaryDisplay().workArea,
          min: { width: WINDOW_SIZE.minWidth, height: WINDOW_SIZE.minHeight }
        }),
        ...limits,
        maximized: saved.maximized
      };
    },

    /**
     * @param {BoundsWindow} window
     */
    attach(window) {
      if (saved?.maximized) {
        window.once("ready-to-show", () => {
          if (!suspended && !window.isDestroyed()) window.maximize();
        });
      }
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      const save = () => {
        clearTimeout(timer);
        timer = undefined;
        if (suspended || window.isDestroyed() || window.isMinimized() || window.isFullScreen())
          return;
        saved = { ...window.getNormalBounds(), maximized: window.isMaximized() };
        try {
          writeAtomicSync(file, JSON.stringify(saved));
        } catch {}
      };
      const later = () => {
        if (suspended) return;
        clearTimeout(timer);
        timer = setTimeout(save, SAVE_DELAY_MS);
      };
      window.on("resize", later);
      window.on("move", later);
      window.on("maximize", later);
      window.on("unmaximize", later);
      window.on("close", save);
    }
  };
}

module.exports = { createWindowBounds };
