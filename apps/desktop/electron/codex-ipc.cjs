const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { STATUS_STATE } = require("./codex-auth.cjs");

/**
 * @param {() => import("electron").BrowserWindow | null} getWindow
 * @returns {(state: unknown) => void}
 */
function publishCodexStatus(getWindow) {
  return (state) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(ipc.codex.onStatus.channel, state);
  };
}

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   trust: import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.codex>,
 *   codexAuth: ReturnType<typeof import("./codex-auth.cjs").createCodexAuth>,
 *   credentialChanged: () => Promise<unknown>,
 * }} options
 */
function registerCodexIpc({ ipcMain, trust, codexAuth, credentialChanged }) {
  defineHandlers(
    ipcMain,
    ipc.codex,
    {
      status: () => codexAuth.status(),
      signIn: async () => {
        const status = await codexAuth.signIn();
        if (status.state === STATUS_STATE.connected) await credentialChanged();
        return status;
      },
      signOut: async () => {
        const status = await codexAuth.signOut();
        await credentialChanged();
        return status;
      }
    },
    trust
  );
}

module.exports = { publishCodexStatus, registerCodexIpc };
