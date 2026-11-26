const path = require("node:path");
const { unlinkSync } = require("node:fs");
const { writeFile } = require("node:fs/promises");
const { isMissingFile } = require("./errno-values.cjs");
const { errorText } = require("./unknown.cjs");
const { onThrowawayProfile } = require("./ephemeral-profile.cjs");

const DRIVE_CURSOR_FLAG = "1";

/** @param {string} directory */
const driveCursorReadyFile = (directory) => path.join(directory, "drive-cursor.ready");

function visibleTagText() {
  const tag = document.getElementById("tag");
  if (!tag?.checkVisibility()) return null;
  const bounds = tag.getBoundingClientRect();
  if (
    bounds.right <= 0 ||
    bounds.bottom <= 0 ||
    bounds.left >= innerWidth ||
    bounds.top >= innerHeight
  )
    return null;
  return tag.textContent;
}

/** @param {string} directory @param {string} tabRef */
function driveCursorFiles(directory, tabRef) {
  const base = path.join(directory, `drive-cursor-${encodeURIComponent(tabRef)}`);
  return { request: `${base}.request`, image: `${base}.png`, error: `${base}.error` };
}

/** @param {string} directory */
function createDriveCursorCapture(directory) {
  return {
    ready: () => writeFile(driveCursorReadyFile(directory), ""),
    /**
     * @param {import("electron").WebContents} contents
     * @param {string} label
     * @param {string} tabRef
     * @param {Promise<unknown>} update
     * @param {() => boolean} isCurrent
     */
    async record(contents, label, tabRef, update, isCurrent) {
      if (!label) return;
      const { request, image, error } = driveCursorFiles(directory, tabRef);
      try {
        unlinkSync(request);
      } catch (cause) {
        if (isMissingFile(cause)) return;
        throw cause;
      }
      try {
        await update;
        const visibleLabel = await contents.executeJavaScript(`(${visibleTagText.toString()})()`);
        if (visibleLabel !== label || !isCurrent())
          throw new Error("The native cursor did not render the requested label");
        const captured = await contents.capturePage(undefined, {
          stayHidden: true,
          stayAwake: true
        });
        if (!isCurrent()) throw new Error("The native cursor changed during capture");
        if (captured.isEmpty()) throw new Error("The native cursor capture was empty");
        const { writeAtomic } = require("./vendor/std.cjs");
        await writeAtomic(image, captured.toPNG());
      } catch (cause) {
        await writeFile(error, errorText(cause));
      }
    }
  };
}

/** @param {Pick<import("electron").App, "isPackaged" | "getPath">} app @param {NodeJS.ProcessEnv} env */
function driveCursorCaptureFor(app, env) {
  if (!env.ARDEN_DESKTOP_DEV_SERVER_URL || env.ARDEN_DRIVE_CURSOR !== DRIVE_CURSOR_FLAG)
    return undefined;
  const directory = app.getPath("userData");
  return onThrowawayProfile(app, directory) ? createDriveCursorCapture(directory) : undefined;
}

module.exports = {
  driveCursorCaptureFor,
  driveCursorFiles,
  driveCursorReadyFile,
  DRIVE_CURSOR_FLAG
};
