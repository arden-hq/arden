const { randomUUID } = require("node:crypto");
const { formatBytes } = require("./vendor/std.cjs");
const { HAND_CAPTURE_KIND, createHandCapture } = require("./hand-capture.cjs");
const { nativeHelper } = require("./native-helpers.cjs");

/** @param {import("./hand-capture.cjs").HandCaptureResult} result */
function describeHandCapture(result) {
  switch (result.kind) {
    case HAND_CAPTURE_KIND.captured:
      return `captured: ${result.appName || "unknown app"}, ${formatBytes(Math.round((result.image.data.length * 3) / 4))}`;
    case HAND_CAPTURE_KIND.permissionNeeded:
      return `permission-needed: screen recording ${result.access}`;
    case HAND_CAPTURE_KIND.failed:
      return `failed: ${result.reason}`;
    case HAND_CAPTURE_KIND.noWindow:
      return "no-window";
  }
}

/**
 * @param {{
 *   app: import("electron").App,
 *   systemPreferences: import("electron").SystemPreferences,
 *   globalShortcut: import("electron").GlobalShortcut,
 *   handNote: ReturnType<typeof import("./hand-note-window.cjs").createHandNoteWindow>,
 * }} deps
 */
function createHandCaptureHost({ app, systemPreferences, globalShortcut, handNote }) {
  const handCapture = createHandCapture({
    binary: nativeHelper("hand-capture", { packaged: app.isPackaged }),
    systemPreferences,
    globalShortcut,
    onPressed: () => {
      void handCapture.capture().then((result) => {
        console.info(`[arden hand-capture] ${describeHandCapture(result)}`);
        if (result.kind === HAND_CAPTURE_KIND.captured)
          handNote.present({
            kind: HAND_CAPTURE_KIND.captured,
            captureId: randomUUID(),
            image: result.image,
            appName: result.appName
          });
        else if (result.kind === HAND_CAPTURE_KIND.permissionNeeded)
          handNote.present({ kind: HAND_CAPTURE_KIND.permissionNeeded, access: result.access });
      });
    }
  });
  return handCapture;
}

module.exports = { createHandCaptureHost };
