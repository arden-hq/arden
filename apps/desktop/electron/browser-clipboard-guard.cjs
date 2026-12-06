/**
 * @template {{
 *   isEmpty: () => boolean,
 *   toPNG: () => Buffer,
 *   getSize?: () => { width: number, height: number },
 *   toBitmap?: () => Buffer,
 * }} [TImage=import("electron").NativeImage]
 * @typedef {{
 *   availableFormats?: () => string[],
 *   readText: () => string,
 *   readHTML: () => string,
 *   readRTF: () => string,
 *   readImage: () => TImage,
 *   write: (data: { text?: string, html?: string, rtf?: string, image?: TImage }) => void,
 *   clear: () => void,
 * }} ClipboardLike
 */

/**
 * @template {{
 *   isEmpty: () => boolean,
 *   toPNG: () => Buffer,
 *   getSize?: () => { width: number, height: number },
 *   toBitmap?: () => Buffer,
 * }} TImage
 * @param {TImage} image
 */
function imageSignature(image) {
  if (typeof image.toBitmap === "function") {
    const size = typeof image.getSize === "function" ? image.getSize() : null;
    return {
      width: size?.width ?? 0,
      height: size?.height ?? 0,
      bytes: image.toBitmap()
    };
  }
  return {
    width: 0,
    height: 0,
    bytes: image.toPNG()
  };
}

/**
 * @template {{
 *   isEmpty: () => boolean,
 *   toPNG: () => Buffer,
 *   getSize?: () => { width: number, height: number },
 *   toBitmap?: () => Buffer,
 * }} TImage
 * @param {ClipboardLike<TImage>} clipboard
 */
function readSnapshot(clipboard) {
  const formats =
    typeof clipboard.availableFormats === "function" ? clipboard.availableFormats() : null;
  const text = clipboard.readText();
  const html = clipboard.readHTML();
  const rtf = clipboard.readRTF();
  const mayHaveImage =
    formats === null || formats.some((format) => format.toLowerCase().startsWith("image/"));
  const image = mayHaveImage ? clipboard.readImage() : null;
  const hasImage = Boolean(image && !image.isEmpty());
  const sig = hasImage && image ? imageSignature(image) : null;
  return { text, html, rtf, image: hasImage ? image : null, sig };
}

/**
 * @param {ReturnType<typeof readSnapshot>} before
 * @param {ReturnType<typeof readSnapshot>} after
 */
function sameSnapshot(before, after) {
  if (before.text !== after.text || before.html !== after.html || before.rtf !== after.rtf)
    return false;
  if (before.sig === null && after.sig === null) return true;
  if (before.sig === null || after.sig === null) return false;
  return (
    before.sig.width === after.sig.width &&
    before.sig.height === after.sig.height &&
    before.sig.bytes.equals(after.sig.bytes)
  );
}

/**
 * @template {{
 *   isEmpty: () => boolean,
 *   toPNG: () => Buffer,
 *   getSize?: () => { width: number, height: number },
 *   toBitmap?: () => Buffer,
 * }} TImage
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
 * @template {{
 *   isEmpty: () => boolean,
 *   toPNG: () => Buffer,
 *   getSize?: () => { width: number, height: number },
 *   toBitmap?: () => Buffer,
 * }} [TImage=import("electron").NativeImage]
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
