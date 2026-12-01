const { spawn } = require("node:child_process");
const { app } = require("electron");
const { fieldOf } = require("./unknown.cjs");
const { nativeHelper } = require("./native-helpers.ts");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");

const PATTERN_CODE = Object.freeze({ alignment: 0, levelChange: 1, generic: 2 });
const MIN_INTERVAL_MS = 40;

/** @typedef {keyof typeof PATTERN_CODE} HapticPattern */

/** @returns {((code: number) => unknown) | null} */
function loadInProcessTick() {
  try {
    const addon = require(nativeHelper("notification-access.node", { packaged: app.isPackaged }));
    const fn = fieldOf(addon, "hapticTick");
    return typeof fn === "function" ? (code) => fn(code) : null;
  } catch {
    return null;
  }
}

/** @param {unknown} value @returns {HapticPattern} */
function parsePattern(value) {
  if (value === "levelChange" || value === "generic") return value;
  return "alignment";
}

function createHaptic() {
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let helper;
  /** @type {((code: number) => unknown) | null | undefined} */
  let inProcess;
  let lastAt = 0;

  /** @param {unknown} rawPattern */
  const tick = (rawPattern) => {
    const now = Date.now();
    if (now - lastAt < MIN_INTERVAL_MS) return;
    lastAt = now;
    const pattern = parsePattern(rawPattern);
    if (inProcess === undefined) inProcess = loadInProcessTick();
    if (inProcess) {
      inProcess(PATTERN_CODE[pattern]);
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
    helper?.stdin?.write(`${pattern}\n`);
  };

  const stop = () => {
    helper?.stdin?.end();
    helper = undefined;
  };

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.haptic>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(ipcMain, ipc.haptic, { tick: (_event, pattern) => tick(pattern) }, trust);
  }

  return { tick, stop, registerIpc };
}

module.exports = { createHaptic };
