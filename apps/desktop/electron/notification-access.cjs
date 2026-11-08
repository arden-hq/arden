const fs = require("node:fs");
const path = require("node:path");
const { fieldOf } = require("./unknown.cjs");

/** @typedef {import("./ipc-payloads.cjs").SystemPermissionStatus} NotificationAccess */

/**
 * Queries the OS in the same process that owns Electron Notification delivery.
 * A sidecar executable would have a different notification identity.
 * @param {{ packaged: boolean }} options
 * @returns {() => Promise<NotificationAccess>}
 */
function createNotificationSettingsQuery({ packaged }) {
  let warned = false;
  /** @param {string} reason @param {"unknown" | "unavailable"} status */
  const failed = (reason, status) => {
    if (!warned) console.warn(`[arden notifications] Cannot read authorization: ${reason}`);
    warned = true;
    return status;
  };
  return async () => {
    if (process.platform !== "darwin") return "unavailable";
    const file = packaged
      ? path.join(process.resourcesPath, "native", "notification-access.node")
      : path.join(__dirname, "../.cache/native/notification-access.node");
    /** @type {unknown} */
    let native;
    try {
      native = require(file);
    } catch {
      return failed("native module unavailable", "unavailable");
    }
    const query = fieldOf(native, "query");
    if (typeof query !== "function") return failed("invalid native module", "unavailable");
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timeout;
    try {
      /** @type {unknown} */
      const result = await Promise.race([
        query(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Notification settings timed out")), 3000);
        })
      ]);
      const bundleId = fieldOf(result, "bundleId");
      const bundlePath = fieldOf(result, "bundlePath");
      const ownerPath = path.dirname(path.dirname(path.dirname(fs.realpathSync(process.execPath))));
      if (
        typeof bundleId !== "string" ||
        bundleId.length === 0 ||
        typeof bundlePath !== "string" ||
        fs.realpathSync(bundlePath) !== ownerPath ||
        (packaged && bundleId !== "com.arden.desktop")
      )
        return failed("notification owner identity mismatch", "unknown");
      switch (fieldOf(result, "authorization")) {
        case 0:
          return "notDetermined";
        case 1:
          return "denied";
        case 2:
        case 3: // Provisional authorization permits quiet delivery, not alerts.
          return "granted";
        default:
          return failed("unrecognized OS authorization", "unknown");
      }
    } catch {
      return failed("OS settings query failed", "unknown");
    } finally {
      clearTimeout(timeout);
    }
  };
}

/**
 * @param {{ query: () => Promise<NotificationAccess> }} options
 */
function createNotificationAccess({ query }) {
  /** @type {NotificationAccess} */
  let access = "unknown";
  let generation = 0;
  return {
    status: () => access,
    async refresh() {
      const request = ++generation;
      access = "unknown";
      try {
        const next = await query();
        if (request === generation) access = next;
      } catch {
        if (request === generation) access = "unknown";
      }
    }
  };
}

module.exports = { createNotificationSettingsQuery, createNotificationAccess };
