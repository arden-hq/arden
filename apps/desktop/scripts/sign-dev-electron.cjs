const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { errorMessage } = require("../electron/unknown.cjs");
const { ENV_FLAG, PLATFORM } = require("../../../tooling/node-values.mjs");

/** @param {string} file @param {string[]} args */
const run = (file, args) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function developmentIdentity() {
  const listed = run("security", ["find-identity", "-v", "-p", "codesigning"]);
  return /^\s*\d+\)\s+([0-9A-F]{40})\s+"Apple Development:/mu.exec(listed)?.[1];
}

/** @param {string} app */
function teamSigned(app) {
  const details = execFileSync("sh", ["-c", 'codesign -dv "$0" 2>&1 || true', app], {
    encoding: "utf8"
  });
  return /TeamIdentifier=(?!not set)\S+/u.test(details);
}

function main() {
  if (process.platform !== PLATFORM.darwin || process.env.ARDEN_SKIP_DEV_SIGN === ENV_FLAG.on)
    return;
  /** @type {string} */
  const executable = require("electron");
  const app = executable.slice(0, executable.indexOf(".app/") + ".app".length);
  if (!app.endsWith(".app") || teamSigned(app)) return;
  const identity = developmentIdentity();
  if (identity === undefined) {
    console.warn(
      "[sign-dev-electron] no Apple Development identity; notifications stay off in dev"
    );
    return;
  }
  run("codesign", ["--force", "--deep", "--sign", identity, app]);
  console.log(`[sign-dev-electron] signed ${path.basename(app)} for notifications`);
}

try {
  main();
} catch (error) {
  console.warn(`[sign-dev-electron] skipped: ${errorMessage(error)}`);
}
