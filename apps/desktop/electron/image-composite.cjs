/**
 * A native view (a browser page) is not
 * part of `webContents.capturePage`, so a screenshot of the window has a hole
 * where the page is; these put the page's own capture into it.
 */

/** @typedef {{ x: number, y: number, width: number, height: number }} Box */

/**
 * @param {{ bitmap: Buffer, width: number, height: number }} base
 * @param {{ bitmap: Buffer, width: number, height: number }} layer
 * @param {number} left @param {number} top
 */
function blit(base, layer, left, top) {
  const startX = Math.max(0, -left);
  const endX = Math.min(layer.width, base.width - left);
  if (endX <= startX) return;
  for (let row = Math.max(0, -top); row < layer.height; row++) {
    const y = top + row;
    if (y >= base.height) break;
    const from = (row * layer.width + startX) * 4;
    const to = (y * base.width + left + startX) * 4;
    layer.bitmap.copy(base.bitmap, to, from, from + (endX - startX) * 4);
  }
}

/**
 * @param {import("electron").NativeImage} windowImage the capture of `area`
 * @param {Box} area
 * @param {{ image: import("electron").NativeImage, bounds: Box }} pane
 * @param {typeof import("electron").nativeImage} nativeImage
 */
function withPane(windowImage, area, pane, nativeImage) {
  const factor = Math.max(...windowImage.getScaleFactors());
  const size = windowImage.getSize(factor);
  const target = {
    width: Math.round(pane.bounds.width * factor),
    height: Math.round(pane.bounds.height * factor)
  };
  if (target.width < 1 || target.height < 1) return windowImage;
  const left = Math.round((pane.bounds.x - area.x) * factor);
  const top = Math.round((pane.bounds.y - area.y) * factor);
  if (left >= size.width || top >= size.height) return windowImage;
  const layer = pane.image.resize(target);
  const layerSize = layer.getSize();
  const base = {
    bitmap: windowImage.toBitmap({ scaleFactor: factor }),
    width: size.width,
    height: size.height
  };
  blit(base, { bitmap: layer.toBitmap(), ...layerSize }, left, top);
  return nativeImage.createFromBitmap(base.bitmap, {
    width: size.width,
    height: size.height,
    scaleFactor: factor
  });
}

module.exports = { withPane };
