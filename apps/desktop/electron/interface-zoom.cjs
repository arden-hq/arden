// Chromium shares zoom per origin; Electron does not keep it on disk.

const fs = require("node:fs");
const path = require("node:path");
const { parseJsonText } = require("./api-response.cjs");

/** Chromium draws 25%–500%; past these levels Arden's chrome stops fitting. */
const MIN_LEVEL = -3;
const MAX_LEVEL = 4;

/** @param {unknown} value @returns {value is number} */
const isZoomLevel = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= MIN_LEVEL && value <= MAX_LEVEL;

/** @param {string} file */
function readLevel(file) {
  try {
    /** @type {unknown} */
    const stored = parseJsonText(fs.readFileSync(file, "utf8"));
    const level =
      typeof stored === "object" && stored !== null ? Reflect.get(stored, "level") : undefined;
    return isZoomLevel(level) ? level : 0;
  } catch {
    return 0;
  }
}

/** @param {Pick<import("electron").App, "getPath">} app */
function createInterfaceZoom(app) {
  const file = path.join(app.getPath("userData"), "interface-zoom.json");
  let level = readLevel(file);
  let applied = false;
  return {
    factor: () => 1.2 ** level,
    /** That factor is only the window's default. The level set on the loaded
     *  page is the origin's zoom, which Arden's other windows share.
     *  @param {import("electron").WebContents} contents */
    attach(contents) {
      contents.on("did-finish-load", () => {
        if (contents.isDestroyed()) return;
        contents.setZoomLevel(level);
        applied = true;
      });
    },
    /** @param {number} next */
    remember(next) {
      if (!applied || !isZoomLevel(next) || next === level) return;
      level = next;
      try {
        fs.writeFileSync(file, JSON.stringify({ level }));
      } catch {}
    }
  };
}

module.exports = { createInterfaceZoom, isZoomLevel };
