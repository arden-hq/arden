const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   trust: import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.terminal>,
 *   app: import("electron").App,
 *   terminals: ReturnType<typeof import("./user-terminal.cjs").createUserTerminalRegistry<import("electron").WebContents>>,
 *   getWindow: () => import("electron").BrowserWindow | null,
 * }} options
 */
function registerTerminalIpc({ ipcMain, trust, app, terminals, getWindow }) {
  defineHandlers(
    ipcMain,
    ipc.terminal,
    {
      open: (event, input) => terminals.open(event.sender, input),
      list: (event, sessionId) => terminals.list(event.sender, sessionId),
      write: (event, id, data) => terminals.write(event.sender, id, data),
      resize: (event, id, cols, rows) => terminals.resize(event.sender, id, cols, rows),
      close: (event, id) => terminals.close(event.sender, id),
      accessibility: () => app.isAccessibilitySupportEnabled()
    },
    trust
  );
  app.on("accessibility-support-changed", (_event, enabled) => {
    const window = getWindow();
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(ipc.terminal.onAccessibilityChange.channel, enabled);
    }
  });
}

module.exports = { registerTerminalIpc };
