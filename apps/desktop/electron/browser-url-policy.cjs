const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { isLoopbackHost, isWithin } = require("./vendor/std.cjs");
const { isOneOf } = require("./unknown.cjs");

const SAFE_SCHEMES = new Set(["http:", "https:", "about:"]);
const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);
const METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "metadata.google.internal",
  "fd00:ec2::254"
]);
const BLANK_PAGE = "about:blank";
const HTML_PAGE = /\.html?$/i;

/** @param {string} hostname */
function bareHost(hostname) {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, "");
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

/** @param {string} hostname */
function isLoopbackOrZeroHost(hostname) {
  const host = bareHost(hostname);
  if (!host) return false;
  if (isLoopbackHost(host)) return true;
  if (host === "0.0.0.0" || host === "::" || host.endsWith(".localhost")) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^::ffff:127\./.test(host) || host === "::ffff:0.0.0.0") return true;
  return false;
}

/** @param {string} hostname */
function isLinkLocalHost(hostname) {
  const host = bareHost(hostname);
  return /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
}

/** @param {URL} parsed */
function effectivePort(parsed) {
  if (parsed.port) {
    const port = Number(parsed.port);
    return Number.isInteger(port) && port > 0 ? port : null;
  }
  return parsed.protocol === "https:" || parsed.protocol === "wss:" ? 443 : 80;
}

/**
 * @param {{ url: string, initiatorUrl?: string | null | undefined, blockedLoopbackPorts?: ReadonlySet<number> | null | undefined }} input
 * @returns {boolean}
 */
function isBlockedBrowserRequest({ url, initiatorUrl, blockedLoopbackPorts }) {
  if (typeof url !== "string" || !URL.canParse(url)) return false;
  const parsed = new URL(url);
  if (!isOneOf(NETWORK_SCHEMES, parsed.protocol)) return false;
  const host = bareHost(parsed.hostname);
  if (METADATA_HOSTS.has(host)) return true;
  const targetIsLoopback = isLoopbackOrZeroHost(host);
  if (targetIsLoopback && blockedLoopbackPorts && blockedLoopbackPorts.size > 0) {
    const port = effectivePort(parsed);
    if (port !== null && blockedLoopbackPorts.has(port)) return true;
  }
  if (
    (targetIsLoopback || isLinkLocalHost(host)) &&
    typeof initiatorUrl === "string" &&
    URL.canParse(initiatorUrl)
  ) {
    const initiator = new URL(initiatorUrl);
    if (
      (initiator.protocol === "http:" || initiator.protocol === "https:") &&
      !isLoopbackOrZeroHost(initiator.hostname)
    ) {
      return true;
    }
  }
  return false;
}

/** @param {unknown} value @param {string | null} [localRoot] @param {ReadonlySet<number> | null} [blockedLoopbackPorts] */
function normalizeBrowserUrl(value, localRoot = null, blockedLoopbackPorts = null) {
  const raw = typeof value === "string" && value.trim() ? value.trim() : BLANK_PAGE;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(candidate);
  if (url.protocol === "file:" && localRoot && isInside(localRoot, fileURLToPath(url))) {
    return url.href;
  }
  if (
    !isOneOf(SAFE_SCHEMES, url.protocol) ||
    (url.protocol === "about:" && url.href !== BLANK_PAGE)
  ) {
    throw new Error(`Unsupported browser URL scheme: ${url.protocol}`);
  }
  if (isBlockedBrowserRequest({ url: url.href, blockedLoopbackPorts })) {
    throw new Error("That address is reserved and cannot be opened in the browser");
  }
  return url.href;
}

/** @param {{ localRoot: string | null, localPdf: boolean }} tab @param {unknown} value @param {ReadonlySet<number> | null} [blockedLoopbackPorts] */
function tabUrl(tab, value, blockedLoopbackPorts = null) {
  const url = normalizeBrowserUrl(value, tab.localRoot, blockedLoopbackPorts);
  if (tab.localPdf && !(url.startsWith("file:") && /\.pdf$/i.test(new URL(url).pathname))) {
    throw new Error("A local PDF tab opens only PDF files in its folder");
  }
  return url;
}

/** @param {string} filePath an absolute path */
function localPage(filePath) {
  const file = realPath(filePath);
  return {
    url: pathToFileURL(file).href,
    localRoot: path.dirname(file),
    localPdf: /\.pdf$/i.test(file)
  };
}

/**
 * @param {string} value a `file:` URL
 * @returns {string} the absolute path
 */
function htmlPagePath(value) {
  const filePath = fileURLToPath(new URL(value));
  if (realPath(filePath) !== path.resolve(filePath)) {
    throw new Error("A local page opens by its real path, not through a link");
  }
  if (!HTML_PAGE.test(filePath)) throw new Error("Only a local HTML file opens as a page");
  if (!fs.statSync(filePath).isFile()) throw new Error(`Not a file: ${filePath}`);
  return filePath;
}

/** @param {{ localRoot: string | null, localPdf: boolean } | undefined} tab @param {string} url */
function mayLoadFile(tab, url) {
  if (!tab) return false;
  try {
    tabUrl(tab, url);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} root @param {string} target */
function isInside(root, target) {
  return isWithin(realPath(root), realPath(target));
}

/** @param {string} value @returns {string} */
function realPath(value) {
  const absolute = path.resolve(value);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(realPath(parent), path.basename(absolute));
  }
}

/** @param {{ getURL(): string; getTitle(): string }} contents */
function pageLabel(contents) {
  const url = contents.getURL() || BLANK_PAGE;
  return { url, title: url === BLANK_PAGE ? "New tab" : contents.getTitle() || "New tab" };
}

module.exports = {
  BLANK_PAGE,
  htmlPagePath,
  isBlockedBrowserRequest,
  localPage,
  mayLoadFile,
  normalizeBrowserUrl,
  pageLabel,
  tabUrl
};
