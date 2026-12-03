const { formatBytes } = require("./vendor/std.cjs");
const { BLANK_PAGE } = require("./browser-url-policy.cjs");
const { visiblePanes } = require("./browser-placements.ts");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;

/**
 * @param {{ tab: import("./browser-tab.cjs").BrowserTab,
 * adapter: Pick<InstanceType<typeof import("./browser-cdp-adapter.ts").DirectCdpAdapter>, "execute">,
 * pointer: ReturnType<typeof import("./browser-pointer.cjs").createBrowserPointer>,
 * annotated: boolean, origin: string, signal?: AbortSignal }} options
 */
async function captureBrowserScreenshot({ tab, adapter, pointer, annotated, origin, signal }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "arden-browser-shot-"));
  const filePath = path.join(directory, "page.png");
  try {
    const before = await pointer.beforeCapture(tab);
    const args = annotated ? [filePath, "--annotate"] : [filePath];
    await adapter.execute(tab.id, "screenshot", args, { signal, timeoutMs: 30_000 });
    const bytes = await fs.readFile(filePath);
    if (bytes.length > MAX_SCREENSHOT_BYTES)
      throw new Error(
        `Browser screenshot exceeds the ${formatBytes(MAX_SCREENSHOT_BYTES)} result limit`
      );
    const screenshotRef = await pointer.captured(tab, before);
    return {
      result: `Captured browser tab ${tab.id}. For visual click/drag, use browser_pointer with screenshot_ref ${screenshotRef}, profile_ref ${tab.profileId}, origin ${origin}, and fractional coordinates (0–1) within this whole image.`,
      preview: "Browser screenshot",
      data: {
        tab_ref: tab.id,
        profile_ref: tab.profileId,
        origin,
        url: tab.guest?.getURL() ?? BLANK_PAGE,
        size: bytes.length,
        screenshot_ref: screenshotRef,
        captured_at: new Date().toISOString()
      },
      modelContent: [
        {
          type: /** @type {const} */ ("image"),
          media_type: "image/png",
          data: bytes.toString("base64")
        }
      ]
    };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
/**
 * @param {ReadonlyMap<string, import("./browser-placements.ts").ViewPlacement>} placements
 * @param {ReadonlyMap<string, import("./browser-tab.cjs").BrowserTab>} tabs
 */
async function captureBrowserPane(placements, tabs) {
  for (const [tabRef, placement] of visiblePanes(placements)) {
    const contents = tabs.get(tabRef)?.guest;
    if (!contents || contents.isDestroyed()) return null;
    try {
      const image = await contents.capturePage();
      return image.isEmpty() ? null : { image, bounds: { ...placement.bounds } };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * @param {{
 *   capturePage: (
 *     rect?: import("electron").Rectangle,
 *     opts?: { stayHidden?: boolean, stayAwake?: boolean }
 *   ) => Promise<{
 *     isEmpty: () => boolean,
 *     getSize: () => { width: number, height: number },
 *     toJPEG: (quality: number) => Buffer,
 *   }>
 * }} contents
 * @param {{ signal: AbortSignal }} options
 */
function captureBrowserStill(contents, { signal }) {
  /** @type {() => void} */
  let abort = () => {};
  /** @type {Promise<never>} */
  const cancelled = new Promise((_resolve, reject) => {
    abort = () => reject(new DOMException("Still cancelled", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  const work = Promise.resolve().then(async () => {
    signal.throwIfAborted();
    const image = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    signal.throwIfAborted();
    if (image.isEmpty()) throw new Error("Empty browser snapshot");
    const bitmap = image.getSize();
    if (bitmap.width <= 0 || bitmap.height <= 0) throw new Error("Empty browser snapshot");
    return {
      data_url: `data:image/jpeg;base64,${image.toJPEG(80).toString("base64")}`,
      width: bitmap.width,
      height: bitmap.height
    };
  });
  return Promise.race([work, cancelled]).finally(() => signal.removeEventListener("abort", abort));
}

module.exports = { captureBrowserScreenshot, captureBrowserPane, captureBrowserStill };
