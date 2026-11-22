/**
 * @param {import("electron").WebContents} contents
 * @param {() => void} left
 */
function onLeavingPage(contents, left) {
  /** @param {import("electron").Event<import("electron").WebContentsDidStartNavigationEventParams>} details */
  const onStart = (details) => {
    if (details.isMainFrame && !details.isSameDocument) left();
  };
  contents.on("did-start-navigation", onStart);
  return () => void contents.off("did-start-navigation", onStart);
}

module.exports = { onLeavingPage };
