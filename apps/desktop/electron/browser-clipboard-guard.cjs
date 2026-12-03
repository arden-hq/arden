/**
 * @template {{ isEmpty: () => boolean, toPNG: () => Buffer }} [TImage=import("electron").NativeImage]
 * @typedef {{
 *   readText: () => string,
 *   readHTML: () => string,
 *   readRTF: () => string,
 *   readImage: () => TImage,
 *   write: (data: { text?: string, html?: string, rtf?: string, image?: TImage }) => void,
 *   clear: () => void,
 * }} ClipboardLike
 */

/**
 * @template {{ isEmpty: () => boolean, toPNG: () => Buffer }} TImage
 * @param {ClipboardLike<TImage>} clipboard
 */
function readSnapshot(clipboard) {
  const text = clipboard.readText();
  const html = clipboard.readHTML();
  const rtf = clipboard.readRTF();
  const image = clipboard.readImage();
  const hasImage = Boolean(image && !image.isEmpty());
  const png = hasImage ? image.toPNG() : null;
  return { text, html, rtf, image: hasImage ? image : null, png };
}

/**
 * @param {ReturnType<typeof readSnapshot>} before
 * @param {ReturnType<typeof readSnapshot>} after
 */
function sameSnapshot(before, after) {
  if (before.text !== after.text || before.html !== after.html || before.rtf !== after.rtf)
    return false;
  if (before.png === null && after.png === null) return true;
  if (before.png === null || after.png === null) return false;
  return before.png.equals(after.png);
}

/**
 * @template {{ isEmpty: () => boolean, toPNG: () => Buffer }} TImage
 * @param {ClipboardLike<TImage>} clipboard
 * @param {ReturnType<typeof readSnapshot<TImage>>} snapshot
 */
function restoreSnapshot(clipboard, snapshot) {
  if (!snapshot.text && !snapshot.html && !snapshot.rtf && !snapshot.image) {
    clipboard.clear();
    return;
  }
  /** @type {{ text?: string, html?: string, rtf?: string, image?: TImage }} */
  const data = {};
  if (snapshot.text) data.text = snapshot.text;
  if (snapshot.html) data.html = snapshot.html;
  if (snapshot.rtf) data.rtf = snapshot.rtf;
  if (snapshot.image) data.image = snapshot.image;
  clipboard.write(data);
}

/**
 * @template {{ isEmpty: () => boolean, toPNG: () => Buffer }} [TImage=import("electron").NativeImage]
 * @param {ClipboardLike<TImage> | null | undefined} clipboard
 */
function createClipboardGuard(clipboard) {
  let depth = 0;
  /** @type {ReturnType<typeof readSnapshot<TImage>> | null} */
  let saved = null;

  /**
   * @template T
   * @param {() => Promise<T>} run
   * @returns {Promise<T>}
   */
  async function guard(run) {
    if (!clipboard) return run();
    if (depth === 0) {
      try {
        saved = readSnapshot(clipboard);
      } catch {
        saved = null;
      }
    }
    depth += 1;
    try {
      return await run();
    } finally {
      depth -= 1;
      if (depth === 0 && saved !== null) {
        const snapshot = saved;
        saved = null;
        try {
          const current = readSnapshot(clipboard);
          if (!sameSnapshot(snapshot, current)) restoreSnapshot(clipboard, snapshot);
        } catch {}
      }
    }
  }

  return Object.freeze({ guard });
}

module.exports = { createClipboardGuard };
