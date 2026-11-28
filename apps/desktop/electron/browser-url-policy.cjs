const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { isWithin } = require("./vendor/std.cjs");
const { isOneOf } = require("./unknown.cjs");

const SAFE_SCHEMES = new Set(["http:", "https:", "about:"]);
const BLANK_PAGE = "about:blank";
const HTML_PAGE = /\.html?$/i;

/** @param {unknown} value @param {string | null} [localRoot] */
function normalizeBrowserUrl(value, localRoot = null) {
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
  return url.href;
}

/** @param {{ localRoot: string | null, localPdf: boolean }} tab @param {unknown} value */
function tabUrl(tab, value) {
  const url = normalizeBrowserUrl(value, tab.localRoot);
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
  localPage,
  mayLoadFile,
  normalizeBrowserUrl,
  pageLabel,
  tabUrl
};
