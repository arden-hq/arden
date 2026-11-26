const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { updateMenuItem } = require("./update-menu.cjs");
const { UPDATE_ASKED_FROM, UPDATE_STATE_KIND } = require("./update-values.cjs");

/**
 * @typedef {Readonly<
 *   | { kind: "disabled" | "idle" }
 *   | { kind: "error", manual: boolean }
 *   | { kind: "checking", manual: boolean }
 *   | { kind: "available" | "ready", version: string, followed: boolean, notes?: import("./release-notes.cjs").UpdateNotes }
 *   | { kind: "restarting", version: string, runs: number }
 *   | { kind: "downloading", version: string, percent: number, followed: boolean, notes?: import("./release-notes.cjs").UpdateNotes }
 *   | { kind: "current", version: string }
 * >} UpdateView
 * @typedef {Readonly<{
 *   state: UpdateView,
 *   row: import("./update-menu.cjs").UpdateMenuItem["row"] & Readonly<{
 *     enabled: boolean,
 *     action: import("./update-menu.cjs").UpdateMenuItem["action"],
 *     title: string | undefined,
 *   }>,
 * }>} UpdateStatus
 */

/**
 * @param {import("./auto-updater.cjs").UpdateState | undefined} state
 * @returns {UpdateStatus}
 */
function updateStatus(state) {
  const item = updateMenuItem(state);
  return {
    state: updateView(state),
    row: { ...item.row, enabled: item.enabled, action: item.action, title: item.toolTip }
  };
}

/**
 * @param {import("./auto-updater.cjs").UpdateState | undefined} state
 * @returns {UpdateView}
 */
function updateView(state) {
  if (state === undefined) return { kind: "disabled" };
  if (state.kind === UPDATE_STATE_KIND.error) return { kind: "error", manual: state.manual };
  return state;
}

/**
 * @param {() => import("electron").BrowserWindow | null} getWindow
 * @returns {(state: import("./auto-updater.cjs").UpdateState) => void}
 */
function publishUpdateStatus(getWindow) {
  return (state) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(ipc.update.onStatus.channel, updateStatus(state));
  };
}

/**
 * @typedef {(typeof UPDATE_ASKED_FROM)[keyof typeof UPDATE_ASKED_FROM]} UpdateAskedFrom
 */

/** @param {unknown} value @returns {UpdateAskedFrom} */
function askedFrom(value) {
  return value === UPDATE_ASKED_FROM.notice ? UPDATE_ASKED_FROM.notice : UPDATE_ASKED_FROM.row;
}

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   trust: import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.update>,
 *   controller: () => ReturnType<typeof import("./auto-updater.cjs").createAutoUpdater> | null,
 *   act: (
 *     action: import("./update-menu.cjs").UpdateMenuItem["action"],
 *     from: UpdateAskedFrom,
 *   ) => Promise<void>,
 *   releaseHistory: () => import("./release-notes.cjs").ReleaseNotes[],
 * }} options
 */
function registerUpdateIpc({ ipcMain, trust, controller, act, releaseHistory }) {
  defineHandlers(
    ipcMain,
    ipc.update,
    {
      status: () => updateStatus(controller()?.getState()),
      act: (_event, from) => act(updateMenuItem(controller()?.getState()).action, askedFrom(from)),
      setAutomatic: (_event, automatic) => {
        if (typeof automatic === "boolean") controller()?.setAutomatic(automatic);
      },
      releaseHistory: () => releaseHistory()
    },
    trust
  );
}

/**
 * @param {() => import("electron").BrowserWindow | null} getWindow
 * @returns {(notice: import("./update-menu.cjs").UpdateNoticeText) => boolean} whether a window took it
 */
function sendUpdateNotice(getWindow) {
  return (notice) => {
    const window = getWindow();
    if (!window || window.isDestroyed() || !window.isVisible()) return false;
    window.webContents.send(ipc.update.onNotice.channel, notice);
    return true;
  };
}

module.exports = { publishUpdateStatus, registerUpdateIpc, sendUpdateNotice };
