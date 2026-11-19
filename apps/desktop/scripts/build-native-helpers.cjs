const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const NATIVE_HELPERS = Object.freeze([
  { name: "settings-window-tracker", source: "SettingsWindowTracker.swift" },
  { name: "hand-capture", source: "HandCapture.swift" },
  { name: "speech-to-text", source: "SpeechToText.swift" },
  // The trackpad tick when the notch opens under the pointer (electron/notch-window.cjs).
  { name: "notch-haptic", source: "NotchHaptic.swift" },
  // The engine's Calendar, Reminders and Contacts tools run it (electron/daemon-environment.cjs).
  { name: "arden-apple", source: "AppleApps.swift" }
]);

/** @param {{ source: string, destination: string, arch?: string }} options */
function buildNativeHelper({ source, destination, arch = process.arch }) {
  if (process.platform !== "darwin") throw new Error("Native helpers require a macOS builder");
  /** @type {Record<string, string>} */
  const targets = { arm64: "arm64-apple-macos13.0", x64: "x86_64-apple-macos13.0" };
  const target = targets[arch];
  if (target === undefined) throw new Error(`Unsupported helper architecture: ${arch}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "arden-swift-"));
  try {
    execFileSync(
      "xcrun",
      [
        "swiftc",
        "-O",
        "-module-cache-path",
        cache,
        "-target",
        target,
        path.join(__dirname, "../native", source),
        "-o",
        destination
      ],
      { stdio: "inherit" }
    );
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
}

/**
 * @param {{ directory: string, arch: string }} options
 */
function buildNotificationAccess({ directory, arch }) {
  const target = arch === "arm64" ? "arm64-apple-macos13.0" : "x86_64-apple-macos13.0";
  if (arch !== "arm64" && arch !== "x64")
    throw new Error(`Unsupported addon architecture: ${arch}`);
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "arden-swift-addon-"));
  try {
    const headers = require("node-api-headers").include_dir;
    fs.writeFileSync(
      path.join(cache, "module.modulemap"),
      `module NodeAPI { header ${JSON.stringify(path.join(headers, "node_api.h"))} export * }\n`
    );
    fs.mkdirSync(directory, { recursive: true });
    execFileSync(
      "xcrun",
      [
        "swiftc",
        "-O",
        "-emit-library",
        "-I",
        cache,
        "-module-cache-path",
        cache,
        "-target",
        target,
        "-Xlinker",
        "-undefined",
        "-Xlinker",
        "dynamic_lookup",
        path.join(__dirname, "../native/NotificationAccess.swift"),
        "-o",
        path.join(directory, "notification-access.node")
      ],
      { stdio: "inherit" }
    );
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
}

/** @param {{ directory: string, arch: string }} options */
function buildNativeHelpers({ directory, arch }) {
  buildNotificationAccess({ directory, arch });
  for (const helper of NATIVE_HELPERS)
    buildNativeHelper({
      source: helper.source,
      destination: path.join(directory, helper.name),
      arch
    });
}

if (require.main === module && process.platform === "darwin") {
  const directory = path.join(__dirname, "../.cache/native");
  const addon = fs.statSync(path.join(directory, "notification-access.node"), {
    throwIfNoEntry: false
  });
  const addonSource = fs.statSync(path.join(__dirname, "../native/NotificationAccess.swift"));
  const builder = fs.statSync(__filename);
  if (!addon || addon.mtimeMs < Math.max(addonSource.mtimeMs, builder.mtimeMs))
    buildNotificationAccess({ directory, arch: process.arch });
  for (const helper of NATIVE_HELPERS) {
    const destination = path.join(__dirname, "../.cache/native", helper.name);
    const built = fs.statSync(destination, { throwIfNoEntry: false });
    const source = fs.statSync(path.join(__dirname, "../native", helper.source));
    if (built && built.mtimeMs >= source.mtimeMs) continue;
    buildNativeHelper({ source: helper.source, destination });
  }
}
module.exports = { buildNativeHelpers };
