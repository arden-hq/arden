const { startupFailureRecord } = require("./desktop-records.cjs");

const ACTIONS = /** @type {const} */ (["retry", "logs", "download", "quit"]);
const LABELS = {
  retry: "Try Again",
  logs: "Open Logs",
  download: "Download Latest",
  quit: "Quit"
};

/**
 * @param {{
 *   app: Pick<import("electron").App, "whenReady" | "relaunch" | "exit">,
 *   dialog: Pick<import("electron").Dialog, "showMessageBox">,
 *   shell: Pick<import("electron").Shell, "showItemInFolder" | "openExternal">,
 *   write: (record: Record<string, unknown>) => Promise<void>,
 *   logFile: string,
 *   downloadUrl: string,
 *   version: string,
 *   system: () => string,
 *   home: string,
 * }} options
 */
function createStartupFailure({
  app,
  dialog,
  shell,
  write,
  logFile,
  downloadUrl,
  version,
  system,
  home
}) {
  let windowShown = false;
  let loaded = false;
  let asking = false;

  /** @param {unknown} error @param {import("./desktop-records.cjs").StartupPhase} phase */
  async function recordFailure(error, phase) {
    const record = startupFailureRecord({ error, phase, version, system: system(), home });
    console.error(`[arden] startup failed (${phase}): ${record.name}: ${record.message}`);
    await write(record).catch(() => undefined);
    return record;
  }

  /** @param {unknown} error @param {import("./desktop-records.cjs").StartupPhase} phase */
  async function fail(error, phase) {
    const record = await recordFailure(error, phase);
    if (windowShown || asking) return;
    asking = true;
    await app.whenReady();
    for (;;) {
      const { response } = await dialog.showMessageBox({
        type: "error",
        message: "Arden couldn’t start.",
        detail: `${record.name}: ${record.message}`.slice(0, 300),
        buttons: ACTIONS.map((action) => LABELS[action]),
        defaultId: 0,
        cancelId: ACTIONS.indexOf("quit"),
        noLink: true
      });
      if (windowShown) return;
      const action = ACTIONS[response] ?? "quit";
      if (action === "logs") {
        shell.showItemInFolder(logFile);
        continue;
      }
      if (action === "retry") app.relaunch();
      if (action === "download") await shell.openExternal(downloadUrl).catch(() => undefined);
      app.exit(action === "retry" ? 0 : 1);
      return;
    }
  }

  /** @param {unknown} error */
  const uncaught = (error) =>
    void (loaded ? recordFailure(error, "uncaught") : fail(error, "uncaught"));

  return {
    fail,
    install() {
      process.on("uncaughtException", uncaught);
    },
    loaded() {
      loaded = true;
    },
    windowShown() {
      windowShown = true;
      process.off("uncaughtException", uncaught);
    }
  };
}

module.exports = { createStartupFailure };
