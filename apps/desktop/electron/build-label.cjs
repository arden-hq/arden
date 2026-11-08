const { execFileSync } = require("node:child_process");
const path = require("node:path");

/**
 * @param {{ version: string, packaged: boolean, commit: string | undefined }} build
 * @returns {{ label: string, about: { applicationVersion: string, version: string } }}
 *   `about` fills the macOS About panel, which reads "Version <applicationVersion> (<version>)".
 */
function buildLabel({ version, packaged, commit }) {
  const short = commit === undefined ? undefined : shortCommit(commit);
  if (!packaged) {
    const label = `${version}-dev+${short ?? "unknown"}`;
    return { label, about: { applicationVersion: label, version: "" } };
  }
  return short === undefined
    ? { label: version, about: { applicationVersion: version, version: "" } }
    : { label: `${version} (${short})`, about: { applicationVersion: version, version: short } };
}

/** @param {string} commit */
function shortCommit(commit) {
  const value = commit.trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(value) ? value.slice(0, 7) : undefined;
}

/**
 * @param {{ packaged: boolean, appPath: string }} app
 * @returns {string | undefined}
 */
function buildCommit({ packaged, appPath }) {
  if (packaged) {
    try {
      const stamp = require(path.join(appPath, "package.json")).ardenCommit;
      return typeof stamp === "string" ? stamp : undefined;
    } catch {
      return undefined;
    }
  }
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: appPath,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000
    }).trim();
  } catch {
    return undefined;
  }
}

module.exports = { buildLabel, buildCommit };
