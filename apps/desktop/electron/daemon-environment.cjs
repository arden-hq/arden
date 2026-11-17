const path = require("node:path");
const { tmpdir } = require("node:os");
const { nativeHelper } = require("./native-helpers.cjs");

/**
 * The profile folder this desktop runs on (installed, development build or a throwaway one), which
 * the engine keeps from sandboxed commands; none outside Electron.
 * @returns {Record<string, string>}
 */
function desktopProfile() {
  try {
    const { app } = require("electron");
    return typeof app?.getPath === "function"
      ? { ARDEN_DESKTOP_PROFILE: app.getPath("userData") }
      : {};
  } catch {
    return {};
  }
}

/**
 * The program the engine's Calendar, Reminders and Contacts tools run (native/AppleApps.swift).
 * macOS only; none outside Electron.
 * @param {{ platform: string, packaged: boolean | undefined }} options
 * @returns {Record<string, string>}
 */
function appleAppsHelper({ platform, packaged }) {
  if (platform !== "darwin" || packaged === undefined) return {};
  return { ARDEN_APPLE_APPS_HELPER: nativeHelper("arden-apple", { packaged }) };
}

/** @returns {boolean | undefined} */
function appPackaged() {
  try {
    const { app } = require("electron");
    return typeof app?.isPackaged === "boolean" ? app.isPackaged : undefined;
  } catch {
    return undefined;
  }
}

/** @returns {NodeJS.ProcessEnv} */
function daemonEnvironment() {
  return {
    NODE_USE_SYSTEM_CA: "1",
    ...process.env,
    ...appleAppsHelper({ platform: process.platform, packaged: appPackaged() }),
    ...desktopProfile(),
    ARDEN_DESKTOP_PROCESS_PID: String(process.pid),
    NODE_ENV: process.env.NODE_ENV ?? "production",
    NODE_COMPILE_CACHE:
      process.env.NODE_COMPILE_CACHE ?? path.join(tmpdir(), "arden-node-compile-cache")
  };
}

module.exports = { daemonEnvironment, appleAppsHelper };
