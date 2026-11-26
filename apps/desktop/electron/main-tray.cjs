const path = require("node:path");
const { downloadUrl } = require("./release-channel.cjs");
const { serviceTrayItems } = require("./service-tray.cjs");
const { UPDATE_ASKED_FROM } = require("./update-values.cjs");

const TRAY_ICON_PATH = path.join(__dirname, "icons", "trayTemplate.png");
const TRAY_ACTION = Object.freeze({ retry: "retry", download: "download", report: "report" });

/**
 * @param {{
 *   app: import("electron").App,
 *   Menu: typeof import("electron").Menu,
 *   Tray: typeof import("electron").Tray,
 *   nativeImage: typeof import("electron").nativeImage,
 *   shell: import("electron").Shell,
 *   localService: ReturnType<typeof import("./local-service.cjs").createLocalService>,
 *   updates: ReturnType<typeof import("./main-updates.cjs").createUpdateHost>,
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

  /** @param {import("./service-tray.cjs").TrayAction} action */
  function runAction(action) {
    mainWindow.show();
    if (action === TRAY_ACTION.retry) void localService.restart().catch(() => {});
    if (action === TRAY_ACTION.download) void shell.openExternal(downloadUrl(app.getVersion()));
    if (action === TRAY_ACTION.report) mainWindow.reportProblem();
  }

  function refresh() {
    if (!tray) return;
    const update = updates.menuItem();
    const updateItem = {
      label: update.label,
      enabled: update.enabled,
      ...(update.toolTip === undefined ? {} : { toolTip: update.toolTip }),
      click: () => void updates.act(update.action, UPDATE_ASKED_FROM.notice)
    };
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Arden", click: mainWindow.show },
        { type: "separator" },
        ...serviceTrayItems(localService.state()).map((item) =>
          item.enabled
            ? { label: item.label, click: () => runAction(item.action) }
            : { label: item.label, enabled: false }
        ),
        updateItem,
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
