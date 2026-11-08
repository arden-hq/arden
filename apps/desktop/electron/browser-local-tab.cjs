const { htmlPagePath, mayLoadFile, tabUrl } = require("./browser-url-policy.cjs");

/**
 * @param {import("electron").WebContents} contents
 * @param {{ localRoot: string | null, localPdf: boolean }} tab
 */
function bindLocalTab(contents, tab) {
  contents.on("did-navigate", (_event, url) => {
    if (!url.startsWith("file:")) tab.localRoot = null;
  });
  contents.on("will-frame-navigate", (event) => {
    if (event.url.startsWith("file:") && !mayLoadFile(tab, event.url)) event.preventDefault();
  });
}

/**
 * @param {{ localRoot: string | null, localPdf: boolean }} tab @param {unknown} value
 */
function navigationUrl(tab, value) {
  const url = tabUrl(tab, value);
  if (url.startsWith("file:")) htmlPagePath(url);
  return url;
}

module.exports = { bindLocalTab, navigationUrl };
