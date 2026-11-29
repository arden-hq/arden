import type { App, BrowserWindow, IpcMain, Menu, MenuItem, Notification } from "electron";
import {
  createAutoUpdater,
  localUpdateFeed,
  type AutoUpdaterController,
  type UpdateAnnouncement,
  type UpdateState
} from "./auto-updater.ts";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import { releaseChannel } from "./release-channel.cjs";
import type { ReleaseNotes, UpdateNotes } from "./release-notes.cjs";
import { countOf } from "./vendor/std.cjs";

export const UPDATE_ASKED_FROM = { row: "row", notice: "notice" } as const;
export type UpdateAskedFrom = (typeof UPDATE_ASKED_FROM)[keyof typeof UPDATE_ASKED_FROM];

type UpdateAction = "check" | "follow" | "install";

interface UpdateRow {
  readonly label: string;
  readonly icon: "refresh" | "check" | "alert";
  readonly trailing: string | undefined;
  readonly trailingAction: boolean;
  readonly busy: boolean;
  readonly attention: boolean;
}

export interface UpdateMenuItem {
  readonly label: string;
  readonly enabled: boolean;
  readonly action: UpdateAction | "none";
  readonly toolTip: string | undefined;
  readonly row: UpdateRow;
}

interface UpdateNoticeText {
  readonly title: string;
  readonly detail: string | undefined;
  readonly status: Readonly<{ word: string; tone: "info" | "danger" }> | undefined;
  readonly action: Readonly<{ label: string }> | undefined;
}

type UpdateView = Readonly<
  | { kind: "disabled" | "idle" }
  | { kind: "error"; manual: boolean }
  | { kind: "checking"; manual: boolean }
  | { kind: "available" | "ready"; version: string; followed: boolean; notes?: UpdateNotes }
  | { kind: "restarting"; version: string; runs: number }
  | {
      kind: "downloading";
      version: string;
      percent: number;
      followed: boolean;
      notes?: UpdateNotes;
    }
  | { kind: "current"; version: string }
>;

const APP_MENU_ITEM_ID = "app-check-for-updates";

const row = (label: string, rest: Partial<Omit<UpdateRow, "label">> = {}): UpdateRow =>
  Object.freeze({
    label,
    icon: "refresh",
    trailing: undefined,
    trailingAction: false,
    busy: false,
    attention: false,
    ...rest
  });

const CHECK: UpdateMenuItem = Object.freeze({
  label: "Check for Updates…",
  enabled: true,
  action: "check",
  toolTip: undefined,
  row: row("Check for updates")
});

function updateMenuItem(state: UpdateState | undefined): UpdateMenuItem {
  if (state === undefined)
    return { ...CHECK, enabled: false, action: "none", toolTip: "Updates are off in development" };
  switch (state.kind) {
    case "idle":
      return CHECK;
    case "error":
      return state.manual
        ? {
            label: "Couldn’t Check for Updates. Try Again…",
            enabled: true,
            action: "check",
            toolTip: state.reason,
            row: row("Couldn’t check", { icon: "alert", trailing: "Retry", trailingAction: true })
          }
        : CHECK;
    case "checking":
      return state.manual
        ? {
            label: "Checking for Updates…",
            enabled: false,
            action: "none",
            toolTip: undefined,
            row: row("Checking…", { busy: true })
          }
        : CHECK;
    case "current":
      return {
        label: `Arden ${state.version} is Up to Date`,
        enabled: true,
        action: "check",
        toolTip: undefined,
        row: row("Up to date", { icon: "check" })
      };
    case "available":
    case "downloading": {
      const percent = state.kind === "downloading" ? state.percent : 0;
      if (!state.followed)
        return {
          label: `Update to ${state.version}…`,
          enabled: true,
          action: "follow",
          toolTip: `Arden ${state.version} is available`,
          row: row("Update available", { attention: true })
        };
      return {
        label: `Updating to ${state.version}… ${percent}%`,
        enabled: false,
        action: "none",
        toolTip: undefined,
        row: row("Updating…", { trailing: `${percent}%`, busy: true, attention: true })
      };
    }
    case "ready":
      return {
        label: `Restart to Update to ${state.version}`,
        enabled: true,
        action: "install",
        toolTip: `Arden ${state.version} is ready`,
        row: row("Update ready", { trailing: "Restart", trailingAction: true, attention: true })
      };
    case "restarting":
      return {
        label: "Restarting to Update…",
        enabled: false,
        action: "none",
        toolTip: undefined,
        row: row(state.runs === 0 ? "Restarting…" : `Pausing ${countOf(state.runs, "run")}…`, {
          busy: true,
          attention: true
        })
      };
  }
}

function updateNoticeText(notice: UpdateAnnouncement): UpdateNoticeText {
  switch (notice.kind) {
    case "current":
      return {
        title: "Arden is up to date",
        detail: undefined,
        status: { word: notice.version, tone: "info" },
        action: undefined
      };
    case "failed":
      return {
        title: "Couldn’t check",
        detail: notice.reason,
        status: { word: "Failed", tone: "danger" },
        action: { label: "Try again" }
      };
    case "ready":
      return {
        title: `Arden ${notice.version} is ready`,
        detail: "Restart to finish updating.",
        status: undefined,
        action: { label: "Restart" }
      };
  }
}

function updateStatus(state: UpdateState | undefined) {
  const item = updateMenuItem(state);
  let view: UpdateView;
  if (state === undefined) view = { kind: "disabled" };
  else if (state.kind === "error") view = { kind: "error", manual: state.manual };
  else view = state;
  return {
    state: view,
    row: { ...item.row, enabled: item.enabled, action: item.action, title: item.toolTip }
  };
}

export function registerUpdateIpc({
  ipcMain,
  trust,
  controller,
  act,
  releaseHistory
}: {
  ipcMain: IpcMain;
  trust: TrustPolicies<typeof ipc.update>;
  controller: () => AutoUpdaterController | null;
  act: (action: UpdateMenuItem["action"], from: UpdateAskedFrom) => Promise<void>;
  releaseHistory: () => ReleaseNotes[];
}): void {
  defineHandlers(
    ipcMain,
    ipc.update,
    {
      status: () => updateStatus(controller()?.getState()),
      act: (_event, from) =>
        act(
          updateMenuItem(controller()?.getState()).action,
          from === UPDATE_ASKED_FROM.notice ? UPDATE_ASKED_FROM.notice : UPDATE_ASKED_FROM.row
        ),
      setAutomatic: (_event, automatic) => {
        if (typeof automatic === "boolean") controller()?.setAutomatic(automatic);
      },
      releaseHistory: () => releaseHistory()
    },
    trust
  );
}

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
  const notifications = new Set<Notification>();

  async function act(action: UpdateMenuItem["action"], from: UpdateAskedFrom): Promise<void> {
    askedFrom = from;
    if (action === "check") void controller?.check({ manual: true });
    if (action === "follow") controller?.follow();
    if (action === "install") await controller?.installReady();
  }

  function noticeUpdate(notice: UpdateAnnouncement): void {
    const text = updateNoticeText(notice);
    const window = getMainWindow();
    if (window && !window.isDestroyed() && window.isVisible()) {
      window.webContents.send(ipc.update.onNotice.channel, text);
      return;
    }
    if (!NotificationClass.isSupported()) return;
    const native = new NotificationClass({ title: text.title, body: text.detail ?? "" });
    notifications.add(native);
    native.on("click", showMainWindow);
    native.on("close", () => notifications.delete(native));
    native.show();
  }

  function start(): void {
    if (!app.isPackaged || releaseChannel(app.getVersion()) === undefined) return;
    const { autoUpdater } = require("electron-updater") as typeof import("electron-updater");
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
        const window = getMainWindow();
        if (window && !window.isDestroyed())
          window.webContents.send(ipc.update.onStatus.channel, updateStatus(state));
        if (state.kind === "error") console.warn(`[arden updater] ${state.detail}`);
      },
      announce: (announcement) => {
        if (askedFrom === UPDATE_ASKED_FROM.notice) noticeUpdate(announcement);
      },
      activeRuns,
      install: (complete) => requestQuit({ complete, reason: "restart" })
    });
    controller.start();
    app.on("browser-window-focus", () => controller?.cameToFront());
    app.on("activate", () => controller?.cameToFront());
    refreshTray();
  }

  function installMenu(): void {
    const menu = MenuClass.getApplicationMenu();
    const appMenu = menu?.items.find(
      (item) => (item.role as string | undefined) === "appmenu"
    )?.submenu;
    if (!menu || !appMenu) {
      appMenuItem = { refresh: () => {} };
      return;
    }
    const initial = updateMenuItem(controller?.getState());
    const item = new MenuItemClass({
      id: APP_MENU_ITEM_ID,
      label: initial.label,
      enabled: initial.enabled,
      ...(initial.toolTip === undefined ? {} : { toolTip: initial.toolTip }),
      click: () => void act(updateMenuItem(controller?.getState()).action, UPDATE_ASKED_FROM.notice)
    });
    const about = appMenu.items.findIndex(
      (entry) => (entry.role as string | undefined) === "about"
    );
    appMenu.insert(about + 1, item);
    MenuClass.setApplicationMenu(menu);
    appMenuItem = {
      refresh: () => {
        const next = updateMenuItem(controller?.getState());
        if (item.label === next.label && item.enabled === next.enabled) return;
        item.label = next.label;
        item.enabled = next.enabled;
        const current = MenuClass.getApplicationMenu();
        if (current) MenuClass.setApplicationMenu(current);
      }
    };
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
