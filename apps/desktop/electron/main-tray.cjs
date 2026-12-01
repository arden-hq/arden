const path = require("node:path");
const { downloadUrl } = require("./release-channel.cjs");
const { UPDATE_ASKED_FROM } = require("./main-updates.ts");
const {
  buildTrayWorkItems,
  createTrayIcons,
  resolveTrayIconState,
  trayTooltip
} = require("./tray-icons.cjs");

const ICON_DIR = path.join(__dirname, "icons");

/** @typedef {"retry" | "download" | "report"} TrayAction */
/** @typedef {{ label: string, enabled: false } | { label: string, enabled: true, action: TrayAction }} TrayItem */
/** @typedef {Readonly<import("./server-supervisor-config.ts").ServerState> | undefined} TrayState */
/** @typedef {import("./tray-icons.cjs").TrayWork} TrayWork */

/** @type {TrayWork} */
const NO_WORK = { needsYou: [], working: [] };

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
 *   nativeTheme: import("electron").NativeTheme,
 *   shell: import("electron").Shell,
 *   localService: import("./local-service.ts").LocalService,
 *   updates: import("./main-updates.ts").UpdateHost,
 *   mainWindow: ReturnType<typeof import("./main-window.cjs").createMainWindow>,
 *   openChat: (sessionId: string) => void,
 * }} deps
 */
function createServiceTray({
  app,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  shell,
  localService,
  updates,
  mainWindow,
  openChat
}) {
  /** @type {import("electron").Tray | null} */
  let tray = null;
  /** @type {ReturnType<typeof createTrayIcons> | null} */
  let trayIcons = null;
  /** @type {string} */
  let lastIconKey = "";
  /** @type {TrayWork} */
  let workInfo = NO_WORK;
  /**
   * @type {{
   *   state: "off" | "listening" | "stopped",
   *   muted: boolean,
   *   hasLastAnswer: boolean,
   *   onAsk: () => void,
   *   onStartListen: () => void,
   *   onToggleMute: () => void,
   *   onStop: () => void,
   *   onFinish: (action: "save" | "resume" | "discard") => void,
   *   onShowLast: () => void,
   * } | null}
   */
  let asideInfo = null;

  /** @param {TrayAction} action */
  function runAction(action) {
    mainWindow.show();
    if (action === "retry") void localService.restart().catch(() => {});
    if (action === "download") void shell.openExternal(downloadUrl(app.getVersion()));
    if (action === "report") mainWindow.reportProblem();
  }

  /** @returns {import("electron").MenuItemConstructorOptions[]} */
  function asideMenuItems() {
    if (!asideInfo) return [];
    /** @type {import("electron").MenuItemConstructorOptions[]} */
    const items = [];
    if (asideInfo.state === "listening") {
      items.push({ label: asideInfo.muted ? "Listening (Muted)" : "Listening", enabled: false });
      items.push({ label: "Ask Aside", accelerator: "Alt+Command", click: asideInfo.onAsk });
      items.push({
        label: asideInfo.muted ? "Unmute" : "Mute",
        click: asideInfo.onToggleMute
      });
      items.push({ label: "Stop Listening", click: asideInfo.onStop });
    } else if (asideInfo.state === "stopped") {
      items.push({ label: "Listening Paused", enabled: false });
      items.push({ label: "Save to Main", click: () => asideInfo?.onFinish("save") });
      items.push({ label: "Resume Listening", click: () => asideInfo?.onFinish("resume") });
      items.push({ label: "Discard", click: () => asideInfo?.onFinish("discard") });
    } else {
      items.push({ label: "Ask Aside", accelerator: "Alt+Command", click: asideInfo.onAsk });
      items.push({ label: "Start Listening", click: asideInfo.onStartListen });
    }
    if (asideInfo.hasLastAnswer) {
      items.push({ label: "Show Last Answer", click: asideInfo.onShowLast });
    }
    items.push({ type: "separator" });
    return items;
  }

  function updateIcon() {
    if (!tray || !trayIcons) return;
    const iconState = resolveTrayIconState({
      workingCount: workInfo.working.length,
      needsYouCount: workInfo.needsYou.length,
      listening: asideInfo?.state === "listening",
      muted: asideInfo?.muted === true
    });
    const dark = nativeTheme.shouldUseDarkColors;
    const iconKey = `${iconState}:${dark ? "d" : "l"}`;
    if (iconKey !== lastIconKey) {
      lastIconKey = iconKey;
      tray.setImage(trayIcons.iconFor(iconState, dark));
    }
    tray.setTitle("");
    tray.setToolTip(
      trayTooltip({
        work: workInfo,
        asideState: asideInfo?.state ?? "off",
        muted: asideInfo?.muted === true
      })
    );
  }

  function refresh() {
    if (!tray) return;
    updateIcon();
    const update = updates.menuItem();
    const state = localService.state();
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Arden", click: mainWindow.show },
        { type: "separator" },
        ...buildTrayWorkItems(workInfo, openChat),
        ...asideMenuItems(),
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

  /**
   * @param {{
   *   state: "off" | "listening" | "stopped",
   *   muted: boolean,
   *   hasLastAnswer: boolean,
   *   onAsk: () => void,
   *   onStartListen: () => void,
   *   onToggleMute: () => void,
   *   onStop: () => void,
   *   onFinish: (action: "save" | "resume" | "discard") => void,
   *   onShowLast: () => void,
   * }} next
   */
  function setAside(next) {
    asideInfo = next;
    refresh();
  }

  /** @param {TrayWork} next */
  function setWork(next) {
    workInfo = next;
    refresh();
  }

  function onThemeUpdated() {
    updateIcon();
  }

  function create() {
    trayIcons = createTrayIcons({ nativeImage, iconDir: ICON_DIR });
    tray = new Tray(trayIcons.iconFor("idle", nativeTheme.shouldUseDarkColors));
    lastIconKey = `idle:${nativeTheme.shouldUseDarkColors ? "d" : "l"}`;
    tray.setToolTip("Arden");
    nativeTheme.on("updated", onThemeUpdated);
    refresh();
  }

  function stop() {
    nativeTheme.off("updated", onThemeUpdated);
  }

  return { create, stop, refresh, setAside, setWork };
}

module.exports = { createServiceTray };
