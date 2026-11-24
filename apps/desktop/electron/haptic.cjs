const { spawn } = require("node:child_process");
const { app } = require("electron");
const { nativeHelper } = require("./native-helpers.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");

function createHaptic() {
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let helper;

  const start = () => {
    if (process.platform !== "darwin") return undefined;
    if (helper) return helper;
    const child = spawn(nativeHelper("haptic", { packaged: app.isPackaged }), [], {
      stdio: ["pipe", "ignore", "ignore"]
    });
    helper = child;
    const forget = () => {
      if (helper === child) helper = undefined;
    };
    child.on("error", forget);
    child.on("exit", forget);
    child.stdin?.on("error", () => undefined);
    return child;
  };

  const tick = () => {
    start()?.stdin?.write("tick\n");
  };

  const stop = () => {
    helper?.stdin?.end();
    helper = undefined;
  };

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.haptic>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(ipcMain, ipc.haptic, { tick }, trust);
  }

  return { tick, stop, registerIpc };
}

module.exports = { createHaptic };
