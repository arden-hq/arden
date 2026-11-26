/** @type {Readonly<{ [K in import("./ipc-payloads.cjs").SystemPermissionId]: K }>} */
const SYSTEM_PERMISSION_ID = Object.freeze({
  files: "files",
  fullDiskAccess: "fullDiskAccess",
  screenRecording: "screenRecording",
  notifications: "notifications",
  location: "location",
  microphone: "microphone"
});

/** @type {Readonly<{ [K in import("./ipc-payloads.cjs").SystemPermissionStatus]: K }>} */
const SYSTEM_PERMISSION_STATUS = Object.freeze({
  unknown: "unknown",
  unavailable: "unavailable",
  granted: "granted",
  denied: "denied",
  notDetermined: "notDetermined"
});

const PERMISSION_OWNER_KIND = Object.freeze({ unavailable: "unavailable" });

/** @typedef {import("./system-permission-targets.cjs").PermissionOwner} PermissionOwner */

/**
 * @param {PermissionOwner} owner
 * @returns {owner is Exclude<PermissionOwner, { kind: typeof PERMISSION_OWNER_KIND.unavailable }>}
 */
function isOwnerAvailable(owner) {
  return owner.kind !== PERMISSION_OWNER_KIND.unavailable;
}

module.exports = { SYSTEM_PERMISSION_ID, SYSTEM_PERMISSION_STATUS, isOwnerAvailable };
