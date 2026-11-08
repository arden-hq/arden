const path = require("node:path");
const { tmpdir } = require("node:os");

/** @returns {NodeJS.ProcessEnv} */
function daemonEnvironment() {
  return {
    NODE_USE_SYSTEM_CA: "1",
    ...process.env,
    ARDEN_DESKTOP_PROCESS_PID: String(process.pid),
    NODE_ENV: process.env.NODE_ENV ?? "production",
    NODE_COMPILE_CACHE:
      process.env.NODE_COMPILE_CACHE ?? path.join(tmpdir(), "arden-node-compile-cache")
  };
}

module.exports = { daemonEnvironment };
