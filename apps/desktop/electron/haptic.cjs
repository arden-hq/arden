const { spawn } = require("node:child_process");
const { app } = require("electron");
const { fieldOf } = require("./unknown.cjs");
const { nativeHelper } = require("./native-helpers.ts");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");

/** @returns {(() => unknown) | null} */
function loadInProcessTick() {
  try {
    const addon = require(nativeHelper("notification-access.node", { packaged: app.isPackaged }));
    const fn = fieldOf(addon, "hapticTick");
    return typeof fn === "function" ? () => fn() : null;
  } catch {
    return null;
  }
}

function createHaptic() {
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let helper;
  /** @type {(() => unknown) | null | undefined} */
  let inProcess;

  const tick = () => {
    if (inProcess === undefined) inProcess = loadInProcessTick();
    if (inProcess) {
      inProcess();
      return;
    }
    if (!helper) {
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
    }
    helper?.stdin?.write("tick\n");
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
