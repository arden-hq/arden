const fs = require("node:fs");
const path = require("node:path");
const { showMessageBox } = require("./message-box.cjs");

/**
 * Passkeys with Touch ID in Arden's browser tabs. Electron keeps them in the
 * macOS keychain under Arden's own access group and binds them to this Mac's
 * Secure Enclave: they are made in Arden, are not synced through iCloud
 * Keychain, and the ones Safari or Chrome hold do not show here (only an app
 * Apple approves as a web browser may use those).
 *
 * The keychain group needs the `keychain-access-groups` entitlement, and macOS
 * accepts that only from an app signed with a provisioning profile; one
 * without the profile does not launch. A release carries both
 * (scripts/release/macos.mjs, electron/signing/); a development build has
 * neither, so the app turns Touch ID on only when its bundle holds the
 * profile. Without it, a site asks for a
 * passkey and gets the usual answer that this browser has none.
 */

const TEAM_ID = "95656N7448";
const KEYCHAIN_ACCESS_GROUP = `${TEAM_ID}.com.arden.desktop.webauthn`;
/** macOS shows this as `"Arden" is trying to <reason>`; `$1` is the site. */
const PROMPT_REASON = "sign in to $1";

/**
 * @param {Pick<import("electron").App, "configureWebAuthn">} app
 */
function enablePasskeys(app) {
  const { resourcesPath } = process;
  if (process.platform !== "darwin" || !resourcesPath) return false;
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
 * Which passkey a tab's page signs in with, when the site finds more than one
 * Arden passkey (Electron asks only then).
 * @param {{
 *   dialog: Pick<import("electron").Dialog, "showMessageBox">,
 *   openExternal: (url: string) => Promise<void>,
 *   window: () => import("electron").BrowserWindow | null,
 * }} host
 */
function createPasskeyChooser({ dialog, openExternal, window }) {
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
      const { response } = await showMessageBox(dialog, window(), {
        type: "none",
        message: `Sign in to ${details.relyingPartyId}`,
        buttons,
        cancelId: buttons.length - 1,
        defaultId: 0
      });
      if (response < accounts.length) chosen = accounts[response]?.credentialId;
      else if (url && response === accounts.length) await openExternal(url).catch(() => undefined);
    } finally {
      asking = false;
      callback(chosen);
    }
  };
}

module.exports = { createPasskeyChooser, enablePasskeys, KEYCHAIN_ACCESS_GROUP };
