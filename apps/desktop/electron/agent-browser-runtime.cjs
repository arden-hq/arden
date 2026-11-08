const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const { pipeline } = require("node:stream/promises");
const path = require("node:path");
const { assetFor } = require("./agent-browser-manifest.cjs");

const MAC_SIGNING_REQUIREMENT =
  '=anchor apple generic and certificate leaf[subject.OU] = "95656N7448"';

/** @param {string} filePath */
async function sha256(filePath) {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest("hex");
}

/** @param {string} filePath @returns {Promise<boolean>} */
function hasValidMacSignature(filePath) {
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/codesign",
      ["--verify", "--strict", "--test-requirement", MAC_SIGNING_REQUIREMENT, filePath],
      (error) => resolve(error === null)
    );
  });
}

/** @param {{ packaged: boolean }} options */
async function resolveAgentBrowserBinary({ packaged }) {
  const asset = assetFor();
  const executable = process.platform === "win32" ? "agent-browser.exe" : "agent-browser";
  const filePath = packaged
    ? path.join(process.resourcesPath, "agent-browser", "bin", executable)
    : path.join(__dirname, "..", ".cache", "agent-browser", asset.name);
  let stat;
  try {
    stat = await fs.promises.lstat(filePath);
  } catch {
    throw new Error(`agent-browser ${asset.version} is unavailable at ${filePath}`);
  }
  const isRegularFile = stat.isFile() && !stat.isSymbolicLink();
  const isPinnedRelease =
    isRegularFile && stat.size === asset.size && (await sha256(filePath)) === asset.sha256;
  const valid =
    packaged && process.platform === "darwin"
      ? isPinnedRelease || (isRegularFile && (await hasValidMacSignature(filePath)))
      : isPinnedRelease;
  if (!valid) {
    throw new Error(`agent-browser ${asset.version} failed its integrity check at ${filePath}`);
  }
  return filePath;
}

module.exports = { resolveAgentBrowserBinary };
