const { formatBytes } = require("./vendor/std.cjs");
const { isRecord } = require("./unknown.cjs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;

/**
 * @param {{ tab: import("./browser-manager.cjs").BrowserTab,
 * adapter: Pick<InstanceType<typeof import("./agent-browser-adapter.cjs").AgentBrowserAdapter>, "execute">,
 * pointer: ReturnType<typeof import("./browser-pointer.cjs").createBrowserPointer>,
 * annotated: boolean, origin: string, signal?: AbortSignal }} options
 */
async function captureBrowserScreenshot({ tab, adapter, pointer, annotated, origin, signal }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "arden-browser-shot-"));
  const filePath = path.join(directory, "page.png");
  try {
    const before = await pointer.beforeCapture(tab);
    // Full-page tiling repeats a tab view's visible pixels; capture its viewport.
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
        url: tab.guest?.getURL() ?? "about:blank",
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
 * @param {ReadonlyMap<string, import("./browser-placements.cjs").ViewPlacement>} placements
 * @param {ReadonlyMap<string, import("./browser-manager.cjs").BrowserTab>} tabs
 */
async function captureBrowserPane(placements, tabs) {
  for (const [tabRef, placement] of placements) {
    if (placement.surface !== "pane" || !placement.visible) continue;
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
 * @param {Pick<import("electron").WebContents, "executeJavaScript" | "capturePage">} contents
 * @param {{ signal: AbortSignal, viewScale: number }} options
 */
function captureBrowserStill(contents, { signal, viewScale }) {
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
    /** @type {unknown} */
    const viewport = await contents.executeJavaScript(
      "({width:innerWidth,height:innerHeight,density:devicePixelRatio})"
    );
    signal.throwIfAborted();
    if (
      !isRecord(viewport) ||
      typeof viewport.width !== "number" ||
      !Number.isFinite(viewport.width) ||
      viewport.width <= 0 ||
      typeof viewport.height !== "number" ||
      !Number.isFinite(viewport.height) ||
      viewport.height <= 0 ||
      typeof viewport.density !== "number" ||
      !Number.isFinite(viewport.density) ||
      viewport.density <= 0
    )
      throw new Error("No browser viewport");
    const image = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    signal.throwIfAborted();
    const bitmap = image.getSize();
    if (
      Math.abs(bitmap.width - viewport.width * viewport.density * viewScale) > 1 ||
      Math.abs(bitmap.height - viewport.height * viewport.density * viewScale) > 1
    )
      throw new Error("The browser snapshot did not match its viewport");
    return {
      data_url: `data:image/jpeg;base64,${image.toJPEG(80).toString("base64")}`,
      width: viewport.width,
      height: viewport.height
    };
  });
  return Promise.race([work, cancelled]).finally(() => signal.removeEventListener("abort", abort));
}

module.exports = { captureBrowserScreenshot, captureBrowserPane, captureBrowserStill };
