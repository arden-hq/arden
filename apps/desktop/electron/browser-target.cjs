const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { fieldOf, isRecord } = require("./unknown.cjs");

const TARGET_WORLD = 7_311;
const CONTEXT_MAX = 240;
const CROP_MAX_WIDTH = 840;
const CROP_MAX_CHARS = 200_000;

/** @param {unknown} value */
function boxOf(value) {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  return [x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    Number(width) > 0 &&
    Number(height) > 0
    ? { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }
    : null;
}

/** @typedef {{ x: number, y: number, width: number, height: number }} Box */

/** @param {Box} box */
const pageScript = (box) => `(() => {
  const box = ${JSON.stringify(box)};
  const flat = (text) => (text || "").replace(/\\s+/g, " ").trim();
  const at = (el) => {
    const r = el.getBoundingClientRect();
    return Math.abs(r.left - box.x) < 2 && Math.abs(r.top - box.y) < 2 &&
      Math.abs(r.width - box.width) < 2 && Math.abs(r.height - box.height) < 2;
  };
  let el = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  while (el && !at(el) && el.parentElement) el = el.parentElement;
  if (!el || !at(el)) el = [...document.querySelectorAll("button,a,input,select,textarea,label,[role]")].find(at) || null;
  let context = null;
  if (el) {
    const own = flat(el.innerText || el.getAttribute("aria-label"));
    for (let p = el.parentElement, i = 0; p && i < 6; p = p.parentElement, i++) {
      const text = flat(p.innerText);
      if (text.length > 400) break;
      if (text.length >= own.length + 12) { context = text; break; }
    }
  }
  return { context, viewport: { width: innerWidth, height: innerHeight } };
})()`;

/** @param {Box} box @param {Box} viewport @returns {Box} */
function cropRect(box, viewport) {
  const left = Math.max(0, box.x - 24);
  const right = Math.min(viewport.width, box.x + box.width + 24);
  const grow = Math.max(0, Math.min(viewport.width, 420) - (right - left)) / 2;
  const x = Math.max(0, left - grow);
  const width = Math.min(viewport.width - x, right - left + 2 * grow);
  const y = Math.max(0, box.y - 96);
  const height = Math.min(viewport.height, box.y + box.height + 24) - y;
  return { x, y, width, height };
}

/**
 * @param {{
 *   nativeImage: Pick<typeof import("electron").nativeImage, "createFromPath"> & {
 *     createFromBuffer?: typeof import("electron").nativeImage.createFromBuffer
 *   },
 *   adapter: { box: (tabRef: string, nodeRef: string, options: { signal?: AbortSignal }) => Promise<unknown>,
 *     execute: (tabRef: string, command: string, args: string[], options: { signal?: AbortSignal, timeoutMs?: number }) => Promise<unknown> }
 * }} deps
 */
function createBrowserTargetReader({ nativeImage, adapter }) {
  /** @param {{ tab: import("./browser-tab.cjs").BrowserTab, nodeRef: string, cropAllowed: boolean, signal?: AbortSignal }} input */
  return async function readTarget({ tab, nodeRef, cropAllowed, signal }) {
    const reply = record(await adapter.box(tab.id, nodeRef, { signal }));
    const box = boxOf(reply?.success === false ? null : (record(reply?.data) ?? reply));
    const guest = tab.guest;
    if (!box || !guest) return { context: null, crop: null };
    const page = record(
      await guest.executeJavaScriptInIsolatedWorld(TARGET_WORLD, [{ code: pageScript(box) }])
    );
    const context =
      typeof page?.context === "string" && page.context.length > 0
        ? page.context.slice(0, CONTEXT_MAX)
        : null;
    const viewport = boxOf({ x: 0, y: 0, ...record(page?.viewport) });
    const visible =
      viewport !== null &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width &&
      box.y + box.height <= viewport.height;
    if (!cropAllowed || !visible) return { context, crop: null };
    return { context, crop: await capture({ tab, box, viewport, signal }).catch(() => null) };
  };

  /** @param {{ tab: import("./browser-tab.cjs").BrowserTab, signal?: AbortSignal }} input */
  async function loadScreenshot({ tab, signal }) {
    if (typeof nativeImage.createFromBuffer === "function") {
      const reply = await adapter.execute(tab.id, "screenshot", [], { signal, timeoutMs: 15_000 });
      const base64 = fieldOf(fieldOf(reply, "data"), "base64");
      if (typeof base64 === "string" && base64.length > 0) {
        return nativeImage.createFromBuffer(Buffer.from(base64, "base64"));
      }
    }
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "arden-browser-target-"));
    try {
      const file = path.join(directory, "page.png");
      await adapter.execute(tab.id, "screenshot", [file], { signal, timeoutMs: 15_000 });
      return nativeImage.createFromPath(file);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }

  /** @param {{ tab: import("./browser-tab.cjs").BrowserTab, box: Box, viewport: Box, signal?: AbortSignal }} input */
  async function capture({ tab, box, viewport, signal }) {
    const shot = await loadScreenshot({ tab, signal });
    const size = shot.getSize();
    if (shot.isEmpty() || size.width === 0) return null;
    const scale = size.width / viewport.width;
    const rect = cropRect(box, viewport);
    const cut = shot.crop({
      x: Math.round(rect.x * scale),
      y: Math.round(rect.y * scale),
      width: Math.round(rect.width * scale),
      height: Math.round(rect.height * scale)
    });
    const fit = cut.getSize().width > CROP_MAX_WIDTH ? cut.resize({ width: CROP_MAX_WIDTH }) : cut;
    const png = `data:image/png;base64,${fit.toPNG().toString("base64")}`;
    const src =
      png.length <= CROP_MAX_CHARS
        ? png
        : `data:image/jpeg;base64,${fit.toJPEG(80).toString("base64")}`;
    if (src.length > CROP_MAX_CHARS) return null;
    const { width, height } = fit.getSize();
    return {
      src,
      width,
      height,
      ring: {
        x: (box.x - rect.x) / rect.width,
        y: (box.y - rect.y) / rect.height,
        width: box.width / rect.width,
        height: box.height / rect.height
      }
    };
  }
}

/**
 * @param {{
 *   manager: unknown,
 *   secrets: { refuseScreenshot: (tab: import("./browser-tab.cjs").BrowserTab) => void },
 *   readTarget: ReturnType<typeof createBrowserTargetReader>,
 *   requireSessionTab: (manager: any, sessionId: string, tabRef: string) => import("./browser-tab.cjs").BrowserTab
 * }} deps
 */
function targetAnswerer({ manager, secrets, readTarget, requireSessionTab }) {
  /** @param {string} sessionId @param {{ tabRef: string, nodeRef: string }} operation @param {AbortSignal} [signal] */
  return async (sessionId, operation, signal) => {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    let cropAllowed = true;
    try {
      secrets.refuseScreenshot(tab);
    } catch {
      cropAllowed = false;
    }
    const seen = await readTarget({ tab, nodeRef: operation.nodeRef, cropAllowed, signal }).catch(
      () => ({ context: null, crop: null })
    );
    return { result: "Target read", preview: "Target read", data: seen };
  };
}

/**
 * @param {Record<string, unknown>} input
 * @param {(value: unknown, label: string, options: { max: number, pattern: RegExp }) => string} string
 * @param {RegExp} tabPattern
 * @param {RegExp} nodePattern
 * @returns {{ type: "target", tabRef: string, nodeRef: string }}
 */
function targetOperation(input, string, tabPattern, nodePattern) {
  return {
    type: "target",
    tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: tabPattern }),
    nodeRef: string(input.nodeRef, "browser node ref", { max: 32, pattern: nodePattern })
  };
}

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function record(value) {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

module.exports = { createBrowserTargetReader, targetAnswerer, targetOperation };
