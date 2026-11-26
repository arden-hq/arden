const { randomUUID } = require("node:crypto");
const { formatBytes } = require("./vendor/std.cjs");
const { createHandCapture } = require("./hand-capture.cjs");
const { nativeHelper } = require("./native-helpers.cjs");

const CAPTURE = Object.freeze({
  captured: "captured",
  permissionNeeded: "permission-needed",
  failed: "failed",
  noWindow: "no-window"
});

/** @param {import("./hand-capture.cjs").HandCaptureResult} result */
function describeHandCapture(result) {
  switch (result.kind) {
    case CAPTURE.captured:
      return `captured: ${result.appName || "unknown app"}, ${formatBytes(Math.round((result.image.data.length * 3) / 4))}`;
    case CAPTURE.permissionNeeded:
      return `permission-needed: screen recording ${result.access}`;
    case CAPTURE.failed:
      return `failed: ${result.reason}`;
    case CAPTURE.noWindow:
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
        if (result.kind === CAPTURE.captured)
          handNote.present({
            kind: CAPTURE.captured,
            captureId: randomUUID(),
            image: result.image,
            appName: result.appName
          });
        else if (result.kind === CAPTURE.permissionNeeded)
          handNote.present({ kind: CAPTURE.permissionNeeded, access: result.access });
      });
    }
  });
  return handCapture;
}

module.exports = { createHandCaptureHost };
