/**
 * @typedef {{
 *   surface: "pane",
 *   tabRef: string,
 *   rect: { x: number, y: number, width: number, height: number },
 *   radius: number,
 *   scale: number,
 *   visible: boolean,
 * }} Placement
 */

/**
 * @typedef {{
 *   surface: Placement["surface"],
 *   bounds: { x: number, y: number, width: number, height: number },
 *   radius: number,
 *   scale: number,
 *   visible: boolean,
 * }} ViewPlacement
 */

const { fieldOf, isRecord } = require("./unknown.cjs");

const PLACEMENT_SURFACE = Object.freeze({ pane: "pane" });
const MAX_PLACEMENTS = 16;
const MIN_SCALE = 0.05;
const MAX_SCALE = 1;
const MIN_FRAME = 1;

/** @param {unknown} value */
function finite(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * @param {unknown} value
 * @returns {Placement[]}
 */
function parsePlacements(value) {
  if (!Array.isArray(value)) return [];
  /** @type {Placement[]} */
  const placements = [];
  for (const item of value.slice(0, MAX_PLACEMENTS)) {
    if (!isRecord(item)) continue;
    const { surface, tab_ref: tabRef, rect, radius, scale, visible } = item;
    if (surface !== PLACEMENT_SURFACE.pane) continue;
    if (typeof tabRef !== "string" || tabRef === "") continue;
    const x = finite(fieldOf(rect, "x"));
    const y = finite(fieldOf(rect, "y"));
    const width = finite(fieldOf(rect, "width"));
    const height = finite(fieldOf(rect, "height"));
    if (x === undefined || y === undefined || width === undefined || height === undefined) continue;
    placements.push({
      surface,
      tabRef,
      rect: { x, y, width, height },
      radius: Math.max(0, finite(radius) ?? 0),
      scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, finite(scale) ?? 1)),
      visible: visible === true
    });
  }
  return placements;
}

/**
 * @param {readonly Placement[]} placements
 * @param {number} zoom the renderer's page zoom factor (window DIPs per CSS px)
 * @returns {Map<string, ViewPlacement>}
 */
function resolvePlacements(placements, zoom) {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  /** @type {Map<string, ViewPlacement>} */
  const views = new Map();
  for (const placement of placements) {
    const next = {
      surface: placement.surface,
      bounds: {
        x: Math.round(placement.rect.x * factor),
        y: Math.round(placement.rect.y * factor),
        width: Math.max(MIN_FRAME, Math.round(placement.rect.width * factor)),
        height: Math.max(MIN_FRAME, Math.round(placement.rect.height * factor))
      },
      radius: Math.round(placement.radius * factor),
      scale: placement.scale,
      visible:
        placement.visible && placement.rect.width >= MIN_FRAME && placement.rect.height >= MIN_FRAME
    };
    const current = views.get(placement.tabRef);
    if (!current || beats(next, current)) views.set(placement.tabRef, next);
  }
  return views;
}

/** @param {ViewPlacement} next @param {ViewPlacement} current */
function beats(next, current) {
  return next.visible && !current.visible;
}

/**
 * @param {{ width: number, height: number }} bounds @param {number} scale
 * @returns {{ width: number, height: number, scale: number } | null}
 */
function layoutFor(bounds, scale) {
  if (scale >= MAX_SCALE) return null;
  return {
    width: Math.max(MIN_FRAME, Math.round(bounds.width / scale)),
    height: Math.max(MIN_FRAME, Math.round(bounds.height / scale)),
    scale
  };
}

/**
 * @param {ReadonlyMap<string, ViewPlacement>} placements
 * @returns {Generator<[string, ViewPlacement]>}
 */
function* visiblePanes(placements) {
  for (const entry of placements)
    if (entry[1].surface === PLACEMENT_SURFACE.pane && entry[1].visible) yield entry;
}

module.exports = { layoutFor, parsePlacements, resolvePlacements, visiblePanes };
