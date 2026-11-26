const { createAutoUpdater, localUpdateFeed } = require("./auto-updater.cjs");
const { releaseChannel } = require("./release-channel.cjs");
const { publishUpdateStatus, sendUpdateNotice } = require("./update-ipc.cjs");
const { installAppMenuUpdateItem, updateMenuItem, updateNoticeText } = require("./update-menu.cjs");

const UPDATE_ACTION = Object.freeze({ check: "check", follow: "follow", install: "install" });
const UPDATE_ASKED_FROM = Object.freeze({ row: "row", notice: "notice" });
const UPDATE_STATE_KIND = Object.freeze({ error: "error" });

/**
 * @param {{
 *   app: import("electron").App,
 *   Menu: typeof import("electron").Menu,
 *   MenuItem: typeof import("electron").MenuItem,
 *   Notification: typeof import("electron").Notification,
 *   getMainWindow: () => import("electron").BrowserWindow | null,
 *   showMainWindow: () => unknown,
 *   activeRuns: () => Promise<number | undefined>,
 *   requestQuit: (options: { complete: () => void, reason: "restart" }) => Promise<void>,
 *   refreshTray: () => void,
 * }} deps
 */
function createUpdateHost({
  app,
  Menu,
  MenuItem,
  Notification,
  getMainWindow,
  showMainWindow,
  activeRuns,
  requestQuit,
  refreshTray
}) {
  /** @type {ReturnType<typeof createAutoUpdater> | null} */
  let controller = null;
  /** @type {import("./update-ipc.cjs").UpdateAskedFrom} */
  let askedFrom = UPDATE_ASKED_FROM.row;
  let appMenuItem = { refresh: () => {} };
  const sendNoticeToWindow = sendUpdateNotice(getMainWindow);
  const notifications = new Set();

  /**
   * @param {import("./update-menu.cjs").UpdateMenuItem["action"]} action
   * @param {import("./update-ipc.cjs").UpdateAskedFrom} from
   */
  async function act(action, from) {
    askedFrom = from;
    if (action === UPDATE_ACTION.check) void controller?.check({ manual: true });
    if (action === UPDATE_ACTION.follow) controller?.follow();
    if (action === UPDATE_ACTION.install) await controller?.installReady();
  }

  /** @param {import("./auto-updater.cjs").UpdateAnnouncement} notice */
  function noticeUpdate(notice) {
    const text = updateNoticeText(notice);
    if (sendNoticeToWindow(text) || !Notification.isSupported()) return;
    const native = new Notification({ title: text.title, body: text.detail ?? "" });
    notifications.add(native);
    native.on("click", showMainWindow);
    native.on("close", () => notifications.delete(native));
    native.show();
  }

  /** @param {import("./auto-updater.cjs").UpdateAnnouncement} announcement */
  function announce(announcement) {
    if (askedFrom === UPDATE_ASKED_FROM.notice) noticeUpdate(announcement);
  }

  function start() {
    if (!app.isPackaged || releaseChannel(app.getVersion()) === undefined) return;
    const { autoUpdater } = require("electron-updater");
    const publishUpdate = publishUpdateStatus(getMainWindow);
    const feedUrl = localUpdateFeed({ env: process.env, packaged: app.isPackaged });
    if (feedUrl !== undefined) console.warn(`[arden updater] using local update feed ${feedUrl}`);
    controller = createAutoUpdater({
      updater: autoUpdater,
      version: app.getVersion(),
      ...(feedUrl === undefined ? {} : { feedUrl }),
      quit: () => app.quit(),
      publish: (state) => {
        refreshTray();
        appMenuItem.refresh();
        publishUpdate(state);
        if (state.kind === UPDATE_STATE_KIND.error) console.warn(`[arden updater] ${state.detail}`);
      },
      announce,
      activeRuns,
      install: (complete) => requestQuit({ complete, reason: "restart" })
    });
    controller.start();
    app.on("browser-window-focus", () => controller?.cameToFront());
    app.on("activate", () => controller?.cameToFront());
    refreshTray();
  }

  function installMenu() {
    appMenuItem = installAppMenuUpdateItem({
      Menu,
      MenuItem,
      getItem: () => updateMenuItem(controller?.getState()),
      act: (action) => void act(action, UPDATE_ASKED_FROM.notice)
    });
  }

  return {
    act,
    controller: () => controller,
    dispose: () => controller?.dispose(),
    installMenu,
    installOnQuit: () => controller?.installOnQuit() ?? false,
    menuItem: () => updateMenuItem(controller?.getState()),
    start
  };
}

module.exports = { UPDATE_ASKED_FROM, createUpdateHost };
