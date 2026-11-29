const { ipcContract: ipc } = require("./ipc-contract.cjs");

/**
 * @param {import("electron").BrowserWindow | null | undefined} window */
function isWindowPresented(window) {
  return !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}

/**
 * @param {import("electron").BrowserWindow} window
 * @param {(presented: boolean) => void} onChange */
function watchWindowPresentation(window, onChange) {
  /** @type {boolean | undefined} */
  let previous;
  const publish = () => {
    const presented = isWindowPresented(window);
    if (presented === previous) return;
    previous = presented;
    onChange(presented);
    if (!window.webContents.isDestroyed())
      window.webContents.send(ipc.window.onPresentationChange.channel, presented);
  };
  window.on("show", publish);
  window.on("hide", publish);
  window.on("minimize", publish);
  window.on("restore", publish);
  window.once("closed", () => {
    window.removeListener("show", publish);
    window.removeListener("hide", publish);
    window.removeListener("minimize", publish);
    window.removeListener("restore", publish);
    onChange(false);
  });
  publish();
}

module.exports = { isWindowPresented, watchWindowPresentation };
