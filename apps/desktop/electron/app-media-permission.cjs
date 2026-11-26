const { ELECTRON_PERMISSION, MEDIA_TYPE } = require("./permission-values.cjs");

/**
 * @param {{
 *   permission: string,
 *   mediaTypes: readonly string[] | undefined,
 *   requestingUrl: string,
 *   fromMainWindow: boolean,
 *   isAppDocument: (url: string) => boolean
 * }} request
 * @returns {boolean}
 */
function allowsAppMicrophone({
  permission,
  mediaTypes,
  requestingUrl,
  fromMainWindow,
  isAppDocument
}) {
  if (permission !== ELECTRON_PERMISSION.media || !fromMainWindow) return false;
  if (mediaTypes === undefined || mediaTypes.length === 0) return false;
  return mediaTypes.every((type) => type === MEDIA_TYPE.audio) && isAppDocument(requestingUrl);
}

/**
 * @param {{
 *   session: import("electron").Session,
 *   getMainWindow: () => import("electron").BrowserWindow | null,
 *   isAppDocument: (url: string) => boolean
 * }} options
 */
function installMicrophonePermission({ session, getMainWindow, isAppDocument }) {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      allowsAppMicrophone({
        permission,
        mediaTypes: "mediaTypes" in details ? details.mediaTypes : undefined,
        requestingUrl: details.requestingUrl ?? "",
        fromMainWindow: webContents === getMainWindow()?.webContents,
        isAppDocument
      })
    );
  });
}

module.exports = { installMicrophonePermission };
