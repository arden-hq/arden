const { existsSync } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isWithin } = require("./vendor/std.cjs");

// The packaged renderer is served from this privileged scheme instead of
// file://. Chromium keeps no V8 code cache for file://, so every launch
// recompiled the whole bundle; a standard scheme with `codeCache` does not.
const RENDERER_SCHEME = "arden-app";
const RENDERER_HOST = "renderer";
/** What Chromium sends as the pages' Origin; the daemon answers only it. */
const RENDERER_ORIGIN = `${RENDERER_SCHEME}://${RENDERER_HOST}`;
const RENDERER_ROOT = path.join(__dirname, "../dist/renderer");

/**
 * @param {Pick<import("electron").Protocol, "registerSchemesAsPrivileged">} protocol
 */
function registerRendererScheme(protocol) {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: RENDERER_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true }
    }
  ]);
}

/** @param {string} file */
function rendererUrl(file) {
  return `${RENDERER_SCHEME}://${RENDERER_HOST}/${file}`;
}

/**
 * @param {string} url
 */
function rendererPathOf(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  // Node's URL treats the custom scheme as non-special: its `origin` is "null".
  if (parsed.protocol !== `${RENDERER_SCHEME}:` || parsed.host !== RENDERER_HOST) return undefined;
  const target = path.resolve(RENDERER_ROOT, `.${decodeURIComponent(parsed.pathname)}`);
  if (target === RENDERER_ROOT || !isWithin(RENDERER_ROOT, target)) return undefined;
  return path.relative(RENDERER_ROOT, target);
}

/**
 * @param {{
 *   protocol: Pick<import("electron").Protocol, "handle">,
 *   net: Pick<import("electron").Net, "fetch">,
 * }} electron
 */
function handleRendererScheme({ protocol, net }) {
  protocol.handle(RENDERER_SCHEME, (request) => {
    const relative = rendererPathOf(request.url);
    if (relative === undefined) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(path.join(RENDERER_ROOT, relative)).href);
  });
}

/**
 * @param {{ WebContentsView: typeof import("electron").WebContentsView, userDataPath: string }} options
 */
async function migrateRendererStorage({ WebContentsView, userDataPath }) {
  const markerPath = path.join(userDataPath, "renderer-origin-migrated");
  if (existsSync(markerPath)) return;
  const hostFile = "visualization-frame.html";
  const { webContents } = new WebContentsView({
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  try {
    await webContents.loadURL(pathToFileURL(path.join(RENDERER_ROOT, hostFile)).href);
    const entries = await webContents.executeJavaScript("Object.entries(localStorage)");
    if (entries.length > 0) {
      await webContents.loadURL(rendererUrl(hostFile));
      await webContents.executeJavaScript(`for (const [key, value] of ${JSON.stringify(entries)}) {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }`);
    }
    await fs.writeFile(markerPath, "");
  } finally {
    webContents.close();
  }
}

module.exports = {
  RENDERER_ORIGIN,
  handleRendererScheme,
  migrateRendererStorage,
  registerRendererScheme,
  rendererPathOf,
  rendererUrl
};
