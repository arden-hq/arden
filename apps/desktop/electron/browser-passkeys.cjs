const fs = require("node:fs");
const path = require("node:path");

const KEYCHAIN_ACCESS_GROUP = "95656N7448.com.arden.desktop.webauthn";
const PROMPT_REASON = "sign in to $1";

/**
 * @param {Pick<import("electron").App, "configureWebAuthn">} app
 */
function enablePasskeys(app) {
  const { resourcesPath } = process;
  if (!resourcesPath) return false;
  if (!fs.existsSync(path.join(resourcesPath, "..", "embedded.provisionprofile"))) return false;
  app.configureWebAuthn({
    touchID: { keychainAccessGroup: KEYCHAIN_ACCESS_GROUP, promptReason: PROMPT_REASON }
  });
  return true;
}

/** @param {import("electron").WebAuthnAccount} account */
function accountLabel(account) {
  const name = account.name ?? "";
  const display = account.displayName ?? "";
  if (display && name && display !== name) return `${display} (${name})`;
  return display || name || "Passkey";
}

function pageUrl(/** @type {import("electron").WebFrameMain | null} */ frame) {
  const url = frame?.top?.url ?? "";
  return /^https?:/i.test(url) ? url : null;
}

/**
 * @param {{
 *   dialog: Pick<import("electron").Dialog, "showMessageBox">,
 *   openExternal: (url: string) => Promise<void>,
 *   window: () => import("electron").BrowserWindow | null,
 * }} host
 */
function createPasskeyChooser({ dialog, openExternal, window: getWindow }) {
  let asking = false;
  /**
   * @param {import("electron").SelectWebauthnAccountDetails} details
   * @param {(credentialId?: string | null) => void} callback
   */
  return async function choosePasskey(details, callback) {
    /** @type {string | undefined} */
    let chosen;
    if (asking) {
      callback();
      return;
    }
    asking = true;
    try {
      const { accounts } = details;
      const url = pageUrl(details.frame);
      const buttons = [
        ...accounts.map(accountLabel),
        ...(url ? ["Open in default browser"] : []),
        "Cancel"
      ];
      const owner = getWindow();
      /** @type {import("electron").MessageBoxOptions} */
      const opts = {
        type: "none",
        message: `Sign in to ${details.relyingPartyId}`,
        buttons,
        cancelId: buttons.length - 1,
        defaultId: 0
      };
      const { response } =
        owner && !owner.isDestroyed()
          ? await dialog.showMessageBox(owner, opts)
          : await dialog.showMessageBox(opts);
      if (response < accounts.length) chosen = accounts[response]?.credentialId;
      else if (url && response === accounts.length) await openExternal(url).catch(() => undefined);
    } finally {
      asking = false;
      callback(chosen);
    }
  };
}

module.exports = { createPasskeyChooser, enablePasskeys, KEYCHAIN_ACCESS_GROUP };
