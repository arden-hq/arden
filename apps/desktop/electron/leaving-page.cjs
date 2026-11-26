/**
 * @typedef {(details: Pick<import("electron").WebContentsDidStartNavigationEventParams, "isMainFrame" | "isSameDocument">) => void} LeavingListener
 * @typedef {{
 *   on(event: "did-start-navigation", listener: LeavingListener): void,
 *   off(event: "did-start-navigation", listener: LeavingListener): void,
 * }} LeavingPage
 */
/**
 * @param {LeavingPage} contents
 * @param {() => void} left
 */
function onLeavingPage(contents, left) {
  /** @type {LeavingListener} */
  const onStart = (details) => {
    if (details.isMainFrame && !details.isSameDocument) left();
  };
  contents.on("did-start-navigation", onStart);
  return () => void contents.off("did-start-navigation", onStart);
}

module.exports = { onLeavingPage };
