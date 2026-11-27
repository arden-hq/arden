import type { App, BrowserWindow, Menu, MenuItem, Notification } from "electron";
import {
  createAutoUpdater,
  localUpdateFeed,
  UPDATE_STATE_KIND,
  type AutoUpdaterController,
  type UpdateAnnouncement
} from "./auto-updater.ts";
import { releaseChannel } from "./release-channel.cjs";
import {
  publishUpdateStatus,
  sendUpdateNotice,
  UPDATE_ASKED_FROM,
  type UpdateAskedFrom
} from "./update-ipc.ts";
import {
  installAppMenuUpdateItem,
  UPDATE_ACTION,
  updateMenuItem,
  updateNoticeText,
  type UpdateMenuItem
} from "./update-menu.ts";

export interface UpdateHost {
  readonly act: (action: UpdateMenuItem["action"], from: UpdateAskedFrom) => Promise<void>;
  readonly controller: () => AutoUpdaterController | null;
  readonly dispose: () => void;
  readonly installMenu: () => void;
  readonly installOnQuit: () => boolean;
  readonly menuItem: () => UpdateMenuItem;
  readonly start: () => void;
}

export function createUpdateHost({
  app,
  Menu: MenuClass,
  MenuItem: MenuItemClass,
  Notification: NotificationClass,
  getMainWindow,
  showMainWindow,
  activeRuns,
  requestQuit,
  refreshTray
}: {
  app: App;
  Menu: typeof Menu;
  MenuItem: typeof MenuItem;
  Notification: typeof Notification;
  getMainWindow: () => BrowserWindow | null;
  showMainWindow: () => unknown;
  activeRuns: () => Promise<number | undefined>;
  requestQuit: (options: { complete: () => void; reason: "restart" }) => Promise<void>;
  refreshTray: () => void;
}): UpdateHost {
  let controller: AutoUpdaterController | null = null;
  let askedFrom: UpdateAskedFrom = UPDATE_ASKED_FROM.row;
  let appMenuItem = { refresh: () => {} };
  const sendNoticeToWindow = sendUpdateNotice(getMainWindow);
  const notifications = new Set<Notification>();

  async function act(action: UpdateMenuItem["action"], from: UpdateAskedFrom): Promise<void> {
    askedFrom = from;
    if (action === UPDATE_ACTION.check) void controller?.check({ manual: true });
    if (action === UPDATE_ACTION.follow) controller?.follow();
    if (action === UPDATE_ACTION.install) await controller?.installReady();
  }

  function noticeUpdate(notice: UpdateAnnouncement): void {
    const text = updateNoticeText(notice);
    if (sendNoticeToWindow(text) || !NotificationClass.isSupported()) return;
    const native = new NotificationClass({ title: text.title, body: text.detail ?? "" });
    notifications.add(native);
    native.on("click", showMainWindow);
    native.on("close", () => notifications.delete(native));
    native.show();
  }

  function announce(announcement: UpdateAnnouncement): void {
    if (askedFrom === UPDATE_ASKED_FROM.notice) noticeUpdate(announcement);
  }

  function start(): void {
    if (!app.isPackaged || releaseChannel(app.getVersion()) === undefined) return;
    const { autoUpdater } = require("electron-updater") as typeof import("electron-updater");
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

  function installMenu(): void {
    appMenuItem = installAppMenuUpdateItem({
      Menu: MenuClass,
      MenuItem: MenuItemClass,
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
