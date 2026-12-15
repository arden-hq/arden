const fs = require("node:fs");
const path = require("node:path");
const { isWithin } = require("./vendor/std.cjs");
const { fieldOf, isOneOf, parseJsonText } = require("./unknown.cjs");

const PRIVACY = "x-apple.systempreferences:com.apple.preference.security?";
const SECURITY_PRIVACY_SECTION_LIST =
  "/System/Library/ExtensionKit/Extensions/SecurityPrivacyExtension.appex/Contents/Resources/SectionServiceList.plist";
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
/** @typedef {import("./ipc-payloads.cjs").PrivacySettingsStyle} PrivacySettingsStyle */
const GUIDES = Object.freeze({
  fullDiskAccess: {
    list: "Full Disk Access",
    rebuiltList: "Full Disk Access"
  },
  screenRecording: {
    list: "Screen Recording",
    rebuiltList: "Screen & System Audio Recording"
  }
});
/** @typedef {keyof typeof GUIDES} GuidedPermissionId */

/** @param {string} [sectionListPath] @returns {PrivacySettingsStyle} */
function detectPrivacySettingsStyle(sectionListPath = SECURITY_PRIVACY_SECTION_LIST) {
  try {
    const content = fs.readFileSync(sectionListPath, "utf8");
    if (content.includes("FILE_ACCESS_COMBINED") && content.includes("bypassServicesSection")) {
      return "rebuilt";
    }
  } catch {}
  return "classic";
}

/**
 * @param {GuidedPermissionId} id
 * @param {PrivacySettingsStyle} style
 * @returns {{ id: GuidedPermissionId, list: string, style: PrivacySettingsStyle }}
 */
function guideFor(id, style) {
  const entry = GUIDES[id];
  return {
    id,
    list: style === "rebuilt" ? entry.rebuiltList : entry.list,
    style
  };
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampNumber(value, min, max) {
  return Math.max(min, Math.min(value, max));
}

/**
 * @param {{ frame?: Rect, area: Rect, style: PrivacySettingsStyle, contentHeight?: number }} options
 * @returns {Rect}
 */
function helperBounds({ frame, area, style, contentHeight }) {
  if (style === "rebuilt") {
    const width = Math.min(320, area.width);
    const height = Math.min(Math.max(120, Math.round(contentHeight ?? 240)), area.height);
    if (!frame) {
      return {
        x: Math.round(area.x + (area.width - width) / 2),
        y: Math.round(area.y + area.height - height - 24),
        width,
        height
      };
    }
    const gap = 10;
    const sideY = clampNumber(frame.y + 44, area.y, area.y + area.height - height);
    const rightX = frame.x + frame.width + gap;
    if (rightX + width <= area.x + area.width) {
      return { x: Math.round(rightX), y: Math.round(sideY), width, height };
    }
    const leftX = frame.x - width - gap;
    if (leftX >= area.x) {
      return { x: Math.round(leftX), y: Math.round(sideY), width, height };
    }
    const x = clampNumber(frame.x + (frame.width - width) / 2, area.x, area.x + area.width - width);
    const below = frame.y + frame.height + 8;
    const y = below + height <= area.y + area.height ? below : frame.y + frame.height - height - 8;
    return {
      x: Math.round(x),
      y: Math.round(clampNumber(y, area.y, area.y + area.height - height)),
      width,
      height
    };
  }
  const height = Math.min(Math.max(64, Math.round(contentHeight ?? 64)), area.height);
  if (!frame) {
    const width = Math.min(560, area.width);
    return {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height - 24),
      width,
      height
    };
  }
  const width = Math.min(Math.max(frame.width, 480), area.width);
  const x = clampNumber(frame.x + (frame.width - width) / 2, area.x, area.x + area.width - width);
  const below = frame.y + frame.height + 8;
  const y = below + height <= area.y + area.height ? below : frame.y + frame.height - height - 8;
  return {
    x: Math.round(x),
    y: Math.round(clampNumber(y, area.y, area.y + area.height - height)),
    width,
    height
  };
}

/**
 * @param {ReadonlyArray<"granted" | "denied" | "missing" | "unknown">} results
 * @returns {"granted" | "denied" | "unknown"}
 */
function resolveFullDiskStatus(results) {
  let granted = false;
  for (const result of results) {
    if (result === "denied") return "denied";
    if (result === "granted") granted = true;
  }
  return granted ? "granted" : "unknown";
}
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
  detectPrivacySettingsStyle,
  folderId,
  guideFor,
  helperBounds,
  isOwnerAvailable,
  permissionId,
  probe,
  readAnswered,
  resolveFullDiskStatus,
  resolvePermissionOwner
};
