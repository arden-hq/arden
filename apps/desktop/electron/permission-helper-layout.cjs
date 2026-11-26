/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */

/** @param {{ x: unknown, y: unknown, width: unknown, height: unknown }} value @returns {value is Rect} */
function isRect(value) {
  return [value.x, value.y, value.width, value.height].every(Number.isFinite);
}

const HELPER_HEIGHT = 64;
const HELPER_GAP = 8;

/**
 * @param {{ frame?: Rect, area: Rect }} placement
 */
function helperBounds({ frame, area }) {
  const height = Math.min(HELPER_HEIGHT, area.height);
  if (!frame) {
    const width = Math.min(560, area.width);
    return {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height - 24),
      width,
      height
    };
  }
  const width = Math.min(Math.max(frame.width, 480), area.width);
  const x = Math.max(
    area.x,
    Math.min(frame.x + (frame.width - width) / 2, area.x + area.width - width)
  );
  const below = frame.y + frame.height + HELPER_GAP;
  const y =
    below + height <= area.y + area.height ? below : frame.y + frame.height - height - HELPER_GAP;
  return {
    x: Math.round(x),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))),
    width,
    height
  };
}

module.exports = { helperBounds, isRect };
