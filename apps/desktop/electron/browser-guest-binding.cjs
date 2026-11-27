const { handOver } = require("./browser-cdp-adapter.ts");
const { normalizeBrowserUrl, tabUrl } = require("./browser-url-policy.cjs");
const { bindLocalTab } = require("./browser-local-tab.cjs");
const { pagePreferences, syncMenuShortcuts } = require("./browser-tab.cjs");
const { URL_PROTOCOL } = require("./http-values.cjs");
const { isOneOf } = require("./unknown.cjs");

const FAVICON_URL_LIMIT = 2_048;
const FAVICON_PROTOCOLS = new Set([URL_PROTOCOL.http, URL_PROTOCOL.https]);
const WINDOW_DISPOSITION = Object.freeze({ other: "other", backgroundTab: "background-tab" });
const WINDOW_ACTION = Object.freeze({ allow: "allow", deny: "deny" });

/** @typedef {import("./browser-tab.cjs").BrowserTab} BrowserTab */
/** @typedef {import("electron").WebContents} WebContents */

/** @param {string} value */
function usableFavicon(value) {
  try {
    return value.length <= FAVICON_URL_LIMIT && isOneOf(FAVICON_PROTOCOLS, new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   profile: import("./browser-profiles.cjs").BrowserProfile,
 *   emit: () => void,
 *   syncThrottling: (tab: BrowserTab) => void,
 *   permissions: { pageChanged: (tab: BrowserTab, url: string) => void },
 *   openTab: (options: { url: string, openerTabId: string }) => Promise<unknown>,
 *   adoptTab: (options: { profile: import("./browser-profiles.cjs").BrowserProfile, select: boolean, openerTabId: string, adopted: WebContents }) => void,
 *   destroyed: (tab: BrowserTab) => void,
 * }} host
 * @param {BrowserTab} tab
 * @param {WebContents} contents
 */
function bindGuest(
  { profile, emit, syncThrottling, permissions, openTab, adoptTab, destroyed },
  tab,
  contents
) {
  tab.guest = contents;
  if (tab.cardShop !== null) handOver(contents);
  contents.setUserAgent?.(profile.session.getUserAgent());

  const revise = () => {
    tab.revision += 1;
    emit();
  };
  contents.on("page-title-updated", emit);
  contents.on("page-favicon-updated", (_event, favicons) => {
    tab.faviconUrl = favicons.find(usableFavicon) ?? null;
    emit();
  });
  contents.on("did-start-loading", emit);
  contents.on("did-stop-loading", revise);
  contents.once("did-stop-loading", () => {
    tab.loadedOnce = true;
  });
  contents.on("did-stop-loading", () => syncThrottling(tab));
  contents.on("did-navigate", () => syncThrottling(tab));
  contents.on("did-navigate", revise);
  bindLocalTab(contents, tab);
  contents.on("did-navigate", (_event, url) => permissions.pageChanged(tab, url));
  contents.on("did-navigate-in-page", revise);
  contents.on("render-process-gone", revise);
  /** @param {{ preventDefault(): void }} event @param {string} target */
  const validateNavigation = (event, target) => {
    try {
      tabUrl(tab, target);
    } catch {
      event.preventDefault();
    }
  };
  contents.on("will-navigate", (event, target) => {
    validateNavigation(event, target);
    if (tab.localPdf && /^https?:/i.test(target)) {
      void openTab({ url: target, openerTabId: tab.id }).catch(() => undefined);
    }
  });
  contents.on("will-redirect", validateNavigation);
  contents.once("destroyed", () => {
    if (tab.guest === contents) destroyed(tab);
  });
  contents.setWindowOpenHandler((details) => {
    try {
      normalizeBrowserUrl(details.url);
    } catch {
      return { action: WINDOW_ACTION.deny };
    }
    if (details.disposition === WINDOW_DISPOSITION.other) return { action: WINDOW_ACTION.deny };
    return {
      action: WINDOW_ACTION.allow,
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences: pagePreferences(profile, false) },
      createWindow: (options) => {
        const adopted = /** @type {{ webContents?: WebContents }} */ (options).webContents;
        if (!adopted) throw new Error("Chromium made no page for the new tab");
        adoptTab({
          profile,
          select: details.disposition !== WINDOW_DISPOSITION.backgroundTab,
          openerTabId: tab.id,
          adopted
        });
        return adopted;
      }
    };
  });

  syncMenuShortcuts(tab);
  emit();
}

module.exports = { bindGuest };
