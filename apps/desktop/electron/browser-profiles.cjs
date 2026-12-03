const { isBlockedBrowserRequest, mayLoadFile } = require("./browser-url-policy.cjs");
const { isOneOf } = require("./unknown.cjs");
const { isSecureServerUrl } = require("./vendor/std.cjs");

/** @typedef {{ id: string, partition: string, session: import("electron").Session }} BrowserProfile */
/** @typedef {(details: import("electron").SelectWebauthnAccountDetails, callback: (credentialId?: string | null) => void) => Promise<void>} PasskeyChooser */

const SAFE_PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ELECTRON_USER_AGENT_TOKEN = /\sElectron\/\S+(?=\s|$)/g;
const HTTP_HEADER = Object.freeze({ userAgent: "user-agent" });
const WEBAUTHN_PERMISSIONS = new Set(
  /** @type {const} */ (["publickey-credentials-create", "publickey-credentials-get"])
);

/** @param {unknown} value */
function normalizeProfileId(value) {
  const profileId = typeof value === "string" && value ? value.toLowerCase() : "default";
  if (!SAFE_PROFILE_ID.test(profileId)) throw new Error("Invalid browser profile reference");
  return profileId;
}

/** @param {unknown} value */
function normalizeBrowserUserAgent(value) {
  return String(value ?? "")
    .replace(ELECTRON_USER_AGENT_TOKEN, "")
    .trim();
}

/** @param {string | null | undefined} value */
function isSecureBrowserUrl(value) {
  return (
    typeof value === "string" && URL.canParse(value) && isSecureServerUrl(new URL(value).origin)
  );
}

/**
 * @param {typeof import("electron").session} electronSession
 * @param {string} profileId already normalized
 * @param {{
 *   permissions: Pick<ReturnType<typeof import("./browser-permissions.ts").createPermissionSpace>, "check" | "request">,
 *   tabOf: (contents: import("electron").WebContents | undefined) => { localRoot: string | null, localPdf: boolean, guest?: import("electron").WebContents | null } | undefined,
 *   blockedLoopbackPorts?: () => ReadonlySet<number>,
 *   onDownload?: (event: import("electron").Event, item: import("electron").DownloadItem, contents: import("electron").WebContents) => void,
 *   choosePasskey?: PasskeyChooser,
 * }} policy
 * @returns {BrowserProfile}
 */
function createProfile(
  electronSession,
  profileId,
  { permissions, tabOf, blockedLoopbackPorts, onDownload, choosePasskey }
) {
  const partition = `persist:arden-browser:${profileId}`;
  const browserSession = electronSession.fromPartition(partition, { cache: true });
  const userAgent = normalizeBrowserUserAgent(browserSession.getUserAgent());
  if (userAgent) browserSession.setUserAgent(userAgent);
  browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders ?? {};
    const key = Object.keys(headers).find((name) => name.toLowerCase() === HTTP_HEADER.userAgent);
    if (!key) return callback({});
    const normalized = normalizeBrowserUserAgent(headers[key]);
    if (normalized === headers[key]) return callback({});
    callback({ requestHeaders: { ...headers, [key]: normalized } });
  });
  browserSession.webRequest.onBeforeRequest((details, callback) => {
    if (details.url.startsWith("file:")) {
      callback({ cancel: !mayLoadFile(tabOf(details.webContents), details.url) });
      return;
    }
    const tab = tabOf(details.webContents);
    const initiatorUrl =
      details.referrer || (tab?.guest && !tab.guest.isDestroyed() ? tab.guest.getURL() : "") || "";
    const cancel = isBlockedBrowserRequest({
      url: details.url,
      initiatorUrl: details.resourceType === "mainFrame" ? "" : initiatorUrl,
      blockedLoopbackPorts: blockedLoopbackPorts?.()
    });
    callback({ cancel });
  });
  browserSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const site = permissions.check(webContents, permission, requestingOrigin, details);
    if (site !== undefined) return site;
    if (permission === "storage-access") {
      return isSecureBrowserUrl(requestingOrigin) && isSecureBrowserUrl(details?.embeddingOrigin);
    }
    if (isOneOf(WEBAUTHN_PERMISSIONS, permission)) {
      return isSecureBrowserUrl(requestingOrigin || webContents?.getURL());
    }
    return false;
  });
  browserSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permissions.request(webContents, permission, details, callback)) return;
    if (permission === "storage-access") {
      callback(
        isSecureBrowserUrl(details?.requestingUrl) && isSecureBrowserUrl(webContents?.getURL())
      );
      return;
    }
    callback(
      isOneOf(WEBAUTHN_PERMISSIONS, permission) && isSecureBrowserUrl(webContents?.getURL())
    );
  });
  if (onDownload) {
    browserSession.on("will-download", onDownload);
  }
  if (choosePasskey) {
    browserSession.on("select-webauthn-account", (_event, details, callback) => {
      void choosePasskey(details, callback).catch(() => undefined);
    });
  }
  return { id: profileId, partition, session: browserSession };
}

module.exports = { createProfile, normalizeProfileId };
