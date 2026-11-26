const fs = require("node:fs/promises");
const path = require("node:path");
const { ipcContract, defineHandlers } = require("./ipc-contract.cjs");
const { parseJsonText } = require("./api-response.cjs");
const { fieldOf } = require("./unknown.cjs");
const { URL_PROTOCOL } = require("./http-values.cjs");

const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_ICON_BYTES = 128 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 6000;
const LOCALHOST = "localhost";
/** @typedef {(url: string, init: RequestInit) => Promise<Response>} FetchLike */
/** @typedef {{ buffer: Buffer, type: string, url: string }} FetchedBody */
const MAX_IN_FLIGHT = 6;

const ICON_TYPES = new Set([
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "image/avif"
]);

/** @param {unknown} value */
function publicHost(value) {
  if (typeof value !== "string") return null;
  const host = value.trim().toLowerCase();
  if (!host || host.length > 253) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (host.startsWith(".") || host.endsWith(".") || host.includes("..")) return null;
  if (!host.includes(".")) return null;
  if (/^[0-9.]+$/.test(host)) return null;
  if (host === LOCALHOST || host.endsWith(".localhost") || host.endsWith(".local")) return null;
  if (host.endsWith(".internal") || host.endsWith(".home.arpa")) return null;
  return host;
}

/** @param {string} cacheDir @param {string} host */
function cachePath(cacheDir, host) {
  const file = path.join(cacheDir, `${host}.json`);
  return path.dirname(file) === path.resolve(cacheDir) ? file : null;
}

/** @param {string} cacheDir @param {string} host @returns {Promise<{ icon: string | null } | null>} */
async function readCache(cacheDir, host) {
  const file = cachePath(cacheDir, host);
  if (!file) return null;
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
  let entry;
  try {
    entry = parseJsonText(raw);
  } catch {
    return null;
  }
  const at = fieldOf(entry, "at");
  const icon = fieldOf(entry, "icon");
  if (typeof at !== "number") return null;
  const ttl = icon ? HIT_TTL_MS : MISS_TTL_MS;
  if (Date.now() - at > ttl) return null;
  return { icon: typeof icon === "string" ? icon : null };
}

/** @param {string} cacheDir @param {string} host @param {string | null} icon */
async function writeCache(cacheDir, host, icon) {
  const file = cachePath(cacheDir, host);
  if (!file) return;
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify({ icon, at: Date.now() }), "utf8");
  } catch {}
}

/** @param {FetchLike} fetchImpl @param {string} url @param {number} maxBytes @returns {Promise<FetchedBody | null>} */
async function fetchBounded(fetchImpl, url, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { accept: "*/*" }
    });
    if (!response.ok) return null;
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) return null;
    const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    return { buffer, type, url: response.url || url };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** @param {FetchedBody | null} result */
function asDataUrl(result) {
  if (!result || !ICON_TYPES.has(result.type)) return null;
  return `data:${result.type};base64,${result.buffer.toString("base64")}`;
}

/** @param {string} html */
function declaredIconHref(html) {
  /** @type {{ href: string, touch: boolean }[]} */
  const candidates = [];
  for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = tag[0];
    const rel = /\brel\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const relValue = (rel?.[2] ?? rel?.[3] ?? rel?.[4] ?? "").toLowerCase();
    if (!/\bicon\b/.test(relValue)) continue;
    const href = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const hrefValue = (href?.[2] ?? href?.[3] ?? href?.[4] ?? "").trim();
    if (!hrefValue) continue;
    candidates.push({ href: hrefValue, touch: relValue.includes("apple-touch") });
  }
  candidates.sort((a, b) => Number(a.touch) - Number(b.touch));
  return candidates[0]?.href ?? null;
}

/** @param {FetchLike} fetchImpl @param {string} host */
async function resolveIcon(fetchImpl, host) {
  const root = await fetchBounded(fetchImpl, `https://${host}/favicon.ico`, MAX_ICON_BYTES);
  const rootIcon = asDataUrl(root);
  if (rootIcon) return rootIcon;

  const page = await fetchBounded(fetchImpl, `https://${host}/`, MAX_HTML_BYTES);
  if (!page || !page.type.startsWith("text/html")) return null;
  const href = declaredIconHref(page.buffer.toString("utf8"));
  if (!href) return null;

  let declared;
  try {
    declared = new URL(href, page.url);
  } catch {
    return null;
  }
  if (declared.protocol !== URL_PROTOCOL.https && declared.protocol !== URL_PROTOCOL.http)
    return null;

  return asDataUrl(await fetchBounded(fetchImpl, declared.toString(), MAX_ICON_BYTES));
}

/** @param {{ fetch: FetchLike, cacheDir: string }} options */
function createFaviconResolver({ fetch: fetchImpl, cacheDir }) {
  /** @type {Map<string, string | null>} */
  const memory = new Map();
  /** @type {Map<string, Promise<string | null>>} */
  const inFlight = new Map();
  /** @type {(() => Promise<void>)[]} */
  const queue = [];
  let running = 0;

  const pump = () => {
    while (running < MAX_IN_FLIGHT) {
      const job = queue.shift();
      if (job === undefined) return;
      running += 1;
      job().finally(() => {
        running -= 1;
        pump();
      });
    }
  };

  /** @param {() => Promise<string | null>} work @returns {Promise<string | null>} */
  const schedule = (work) =>
    new Promise((resolve) => {
      queue.push(() => work().then(resolve, () => resolve(null)));
      pump();
    });

  /** @param {unknown} value */
  return async function faviconFor(value) {
    const host = publicHost(value);
    if (!host) return null;
    if (memory.has(host)) return memory.get(host);

    const pending = inFlight.get(host);
    if (pending) return pending;

    const run = (async () => {
      const cached = await readCache(cacheDir, host);
      if (cached) {
        memory.set(host, cached.icon);
        return cached.icon;
      }
      const icon = await schedule(() => resolveIcon(fetchImpl, host));
      memory.set(host, icon);
      await writeCache(cacheDir, host, icon);
      return icon;
    })().finally(() => inFlight.delete(host));

    inFlight.set(host, run);
    return run;
  };
}

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   assertTrustedSender: (event: import("electron").IpcMainInvokeEvent | import("electron").IpcMainEvent) => void,
 *   fetch: FetchLike,
 *   dataRootPath: string,
 * }} options
 */
function registerFavicons({ ipcMain, assertTrustedSender, fetch: fetchImpl, dataRootPath }) {
  const faviconFor = createFaviconResolver({
    fetch: fetchImpl,
    cacheDir: path.join(dataRootPath, "favicons")
  });
  defineHandlers(
    ipcMain,
    ipcContract.favicons,
    {
      get: (_event, host) => faviconFor(host)
    },
    { app: assertTrustedSender }
  );
}

module.exports = { registerFavicons };
