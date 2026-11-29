const path = require("node:path");
const { downloadUrl } = require("./release-channel.cjs");
const { UPDATE_ASKED_FROM } = require("./main-updates.ts");

const TRAY_ICON_PATH = path.join(__dirname, "icons", "trayTemplate.png");

/** @typedef {"retry" | "download" | "report"} TrayAction */
/** @typedef {{ label: string, enabled: false } | { label: string, enabled: true, action: TrayAction }} TrayItem */
/** @typedef {Readonly<import("./server-supervisor-config.ts").ServerState> | undefined} TrayState */

/** @type {TrayItem} */
const REPORT = { label: "Report a Problem…", enabled: true, action: "report" };
/** @type {TrayItem} */
const TRY_AGAIN = { label: "Try Again", enabled: true, action: "retry" };
/** @type {TrayItem} */
const DOWNLOAD = { label: "Download Arden…", enabled: true, action: "download" };
/** @param {string} label @param {TrayItem} action @returns {TrayItem[]} */
const failedLine = (label, action) => [{ label, enabled: false }, action, REPORT];

/** @type {Readonly<Record<string, (detail: string | null) => TrayItem[]>>} */
const FAILED_ITEMS = {
  storage_failed: () => failedLine("Arden Couldn’t Open Its Data", TRY_AGAIN),
  crashed: () => failedLine("Arden Stopped While Starting", TRY_AGAIN),
  start_timeout: () => failedLine("Arden Is Taking Too Long to Start", TRY_AGAIN),
  data_newer: (detail) => {
    const needed =
      detail === null
        ? undefined
        : /last opened by Arden (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(detail)?.[1];
    return needed === undefined
      ? failedLine("Needs a Newer Arden", { ...DOWNLOAD })
      : failedLine(`Needs Arden ${needed} or Newer`, {
          label: `Download Arden ${needed}…`,
          enabled: true,
          action: "download"
        });
  },
  schema_convert_failed: () => failedLine("Arden Couldn’t Update Your Data", TRY_AGAIN),
  incompatible_daemon: () => failedLine("Arden Needs Reinstalling", { ...DOWNLOAD })
};

/** @param {TrayState} state @returns {TrayItem[]} */
const restartingItems = (state) => {
  const attempt = state?.restartAttempt ?? 0;
  return attempt > 0
    ? [{ label: `Arden Is Restarting… (${Math.min(attempt, 3)} of 3)`, enabled: false }, REPORT]
    : [{ label: "Arden Is Restarting…", enabled: false }];
};

/** @type {Readonly<Record<import("./server-supervisor-config.ts").ServerStatus, (state: TrayState) => TrayItem[]>>} */
const STATUS_ITEMS = {
  ready: () => [],
  starting: () => [{ label: "Arden Is Starting…", enabled: false }],
  draining: restartingItems,
  restarting: restartingItems,
  failed: (state) => {
    const reason = state?.reason ?? null;
    return reason !== null && Object.hasOwn(FAILED_ITEMS, reason)
      ? FAILED_ITEMS[reason](state?.detail ?? null)
      : failedLine("Arden Couldn’t Start", TRY_AGAIN);
  },
  stopped: () => [
    { label: "Arden Stopped Working", enabled: false },
    { label: "Restart", enabled: true, action: "retry" },
    REPORT
  ]
};

/**
 * @param {{
 *   app: import("electron").App,
 *   Menu: typeof import("electron").Menu,
 *   Tray: typeof import("electron").Tray,
 *   nativeImage: typeof import("electron").nativeImage,
 *   shell: import("electron").Shell,
 *   localService: import("./local-service.ts").LocalService,
 *   updates: import("./main-updates.ts").UpdateHost,
 *   mainWindow: ReturnType<typeof import("./main-window.cjs").createMainWindow>,
 * }} deps
 */
function createServiceTray({
  app,
  Menu,
  Tray,
  nativeImage,
  shell,
  localService,
  updates,
  mainWindow
}) {
  /** @type {import("electron").Tray | null} */
  let tray = null;

  /** @param {TrayAction} action */
  function runAction(action) {
    mainWindow.show();
    if (action === "retry") void localService.restart().catch(() => {});
    if (action === "download") void shell.openExternal(downloadUrl(app.getVersion()));
    if (action === "report") mainWindow.reportProblem();
  }

  function refresh() {
    if (!tray) return;
    const update = updates.menuItem();
    const state = localService.state();
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Arden", click: mainWindow.show },
        { type: "separator" },
        ...STATUS_ITEMS[state?.status ?? "stopped"](state).map((item) =>
          item.enabled
            ? { label: item.label, click: () => runAction(item.action) }
            : { label: item.label, enabled: false }
        ),
        {
          label: update.label,
          enabled: update.enabled,
          ...(update.toolTip === undefined ? {} : { toolTip: update.toolTip }),
          click: () => void updates.act(update.action, UPDATE_ASKED_FROM.notice)
        },
        { type: "separator" },
        { label: "Quit Arden", click: () => app.quit() }
      ])
    );
  }

  function create() {
    const image = nativeImage.createFromPath(TRAY_ICON_PATH);
    image.setTemplateImage(true);
    tray = new Tray(image);
    tray.setToolTip("Arden");
    refresh();
  }

  return { create, refresh };
}

module.exports = { createServiceTray };
