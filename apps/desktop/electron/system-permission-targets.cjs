const fs = require("node:fs");
const path = require("node:path");
const { isWithin } = require("./vendor/std.cjs");
const { fieldOf, isOneOf, parseJsonText } = require("./unknown.cjs");

const PRIVACY = "x-apple.systempreferences:com.apple.preference.security?";
/** @type {Readonly<Record<PermissionId, string>>} */
const PANES = Object.freeze({
  files: `${PRIVACY}Privacy_FilesAndFolders`,
  fullDiskAccess: `${PRIVACY}Privacy_AllFiles`,
  screenRecording: `${PRIVACY}Privacy_ScreenCapture`,
  notifications: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  location: `${PRIVACY}Privacy_LocationServices`,
  microphone: `${PRIVACY}Privacy_Microphone`
});

/** @typedef {import("./ipc-payloads.cjs").SystemPermissionId} PermissionId */
const GUIDES = Object.freeze({
  fullDiskAccess: { list: "Full Disk Access" },
  screenRecording: { list: "Screen Recording" }
});
/** @typedef {keyof typeof GUIDES} GuidedPermissionId */
/** @type {Readonly<Record<FolderId, string>>} */
const FOLDERS = Object.freeze({
  desktop: "Desktop",
  documents: "Documents",
  downloads: "Downloads"
});
/** @typedef {import("./ipc-payloads.cjs").GuardedFolderId} FolderId */
/** @typedef {Exclude<import("./ipc-payloads.cjs").GuardedFolderStatus, "asking">} FolderAccess */
const DENIED_CODES = new Set(["EPERM", "EACCES"]);
const MISSING_CODES = new Set(["ENOENT", "ENOTDIR"]);
const FULL_DISK_PROBES = ["Library/Safari", "Library/Mail", "Library/Messages"];
/**
 * @typedef {{ kind: "packaged" | "development", name: string, bundlePath: string }
 *   | { kind: "unavailable", name: string }} PermissionOwner
 */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** @typedef {{ sender: import("electron").WebContents, senderFrame: import("electron").WebFrameMain | null }} SenderEvent */

/** @param {unknown} value @returns {PermissionId} */
function permissionId(value) {
  if (typeof value !== "string" || !Object.hasOwn(PANES, value))
    throw new Error("Invalid permission");
  return /** @type {PermissionId} */ (value);
}

/**
 * @param {{ executable: string, packaged: boolean }} options
 * @returns {PermissionOwner}
 */
function resolvePermissionOwner({ executable, packaged }) {
  try {
    const resolved = fs.realpathSync(executable);
    let candidate = path.dirname(resolved);
    while (candidate !== path.dirname(candidate)) {
      if (candidate.endsWith(".app") && isWithin(path.join(candidate, "Contents"), resolved)) {
        return {
          kind: packaged ? "packaged" : "development",
          name: path.basename(candidate),
          bundlePath: candidate
        };
      }
      candidate = path.dirname(candidate);
    }
  } catch {}
  return { kind: "unavailable", name: "Application bundle unavailable" };
}

/** @param {unknown} value @returns {FolderId} */
function folderId(value) {
  if (typeof value !== "string" || !Object.hasOwn(FOLDERS, value))
    throw new Error("Invalid folder");
  return /** @type {FolderId} */ (value);
}

/**
 * @param {string} target
 * @returns {Promise<"granted" | "denied" | "missing" | "unknown">}
 */
async function probe(target) {
  try {
    await fs.promises.readdir(target);
    return "granted";
  } catch (error) {
    const code = fieldOf(error, "code");
    if (isOneOf(DENIED_CODES, code)) return "denied";
    if (isOneOf(MISSING_CODES, code)) return "missing";
    return "unknown";
  }
}

/** @param {string | undefined} file @returns {FolderId[]} */
function readAnswered(file) {
  if (!file) return [];
  try {
    /** @type {unknown} */
    const value = parseJsonText(fs.readFileSync(file, "utf8"));
    const ids = fieldOf(value, "answered");
    return Array.isArray(ids) ? ids.filter((id) => Object.hasOwn(FOLDERS, id)).map(folderId) : [];
  } catch {
    return [];
  }
}

/**
 * @param {PermissionOwner} owner
 * @returns {owner is Exclude<PermissionOwner, { kind: "unavailable" }>}
 */
function isOwnerAvailable(owner) {
  return owner.kind !== "unavailable";
}

module.exports = {
  FOLDERS,
  FULL_DISK_PROBES,
  GUIDES,
  PANES,
  folderId,
  isOwnerAvailable,
  permissionId,
  probe,
  readAnswered,
  resolvePermissionOwner
};
