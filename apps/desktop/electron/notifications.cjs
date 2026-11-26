const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { fieldOf } = require("./unknown.cjs");

const TITLE_MAX = 120;
const BODY_MAX = 300;

/** @param {unknown} value @returns {{ session_id: string, run_id: string, tool_call_id: string } | null} */
function parseApproval(value) {
  const session = fieldOf(value, "session_id");
  const run = fieldOf(value, "run_id");
  const tool = fieldOf(value, "tool_call_id");
  if (typeof session !== "string" || typeof run !== "string" || typeof tool !== "string")
    return null;
  if (session.length === 0 || run.length === 0 || tool.length === 0) return null;
  return { session_id: session, run_id: run, tool_call_id: tool };
}

/** @param {unknown} value @returns {{ id: string, title: string, body: string, approval: { session_id: string, run_id: string, tool_call_id: string } | null } | undefined} */
function parseNotification(value) {
  const id = fieldOf(value, "id");
  const title = fieldOf(value, "title");
  const body = fieldOf(value, "body");
  if (typeof id !== "string" || id.length === 0 || id.length > 300) return undefined;
  if (typeof title !== "string" || title.trim().length === 0) return undefined;
  return {
    id,
    title: title.trim().slice(0, TITLE_MAX),
    body: typeof body === "string" ? body.trim().slice(0, BODY_MAX) : "",
    approval: parseApproval(fieldOf(value, "approval"))
  };
}

/**
 * @param {{
 *   Notification: typeof import("electron").Notification,
 *   getMainWindow: () => import("electron").BrowserWindow | null,
 * }} options
 */
function createNotifications({ Notification, getMainWindow }) {
  /** Shown notifications stay referenced until closed, or macOS may drop their click. */
  const shown = new Set();

  let warnedFailure = false;

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.notifications>} trust */

  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.notifications,
      {
        show: (_event, value) => {
          const notification = parseNotification(value);
          if (notification === undefined || !Notification.isSupported()) return false;
          const native = new Notification({ title: notification.title, body: notification.body });
          shown.add(native);
          native.on("click", () => {
            const main = getMainWindow();
            if (!main || main.isDestroyed()) return;
            if (main.isMinimized()) main.restore();
            main.show();
            main.focus();
            main.webContents.send(ipc.notifications.onOpen.channel, {
              id: notification.id,
              approval: notification.approval
            });
          });
          native.on("close", () => shown.delete(native));
          // macOS refuses notifications from an unsigned app (UNErrorDomain 1); say so once
          // instead of failing silently. `bun run dev` signs the dev Electron for this.
          native.on("failed", (_event, error) => {
            shown.delete(native);
            if (warnedFailure) return;
            warnedFailure = true;
            console.warn(
              `[arden notifications] macOS refused a notification (${error}). An unsigned Electron cannot post them; see scripts/sign-dev-electron.cjs.`
            );
          });
          native.show();
          return true;
        }
      },
      trust
    );
  }

  return { registerIpc };
}

module.exports = {
  createNotifications
};
