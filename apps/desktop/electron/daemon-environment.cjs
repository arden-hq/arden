const path = require("node:path");
const { tmpdir } = require("node:os");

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

/** @returns {NodeJS.ProcessEnv} */
function daemonEnvironment() {
  return {
    NODE_USE_SYSTEM_CA: "1",
    ...process.env,
    ...desktopProfile(),
    ARDEN_DESKTOP_PROCESS_PID: String(process.pid),
    NODE_ENV: process.env.NODE_ENV ?? "production",
    NODE_COMPILE_CACHE:
      process.env.NODE_COMPILE_CACHE ?? path.join(tmpdir(), "arden-node-compile-cache")
  };
}

module.exports = { daemonEnvironment };
