const { handOver } = require("./browser-cdp-bridge.cjs");
const { BrowserToolHostError } = require("./browser-tool-errors.cjs");

/**
 * A tab handed over to the owner for a card payment (`handOverTab`, before the first character of
 * the card is typed) is not the agent's any more. The boundary is that the agent has no
 * connection to it: none is left and none can be made (`browser-cdp-bridge.cjs`; the browser
 * manager hands over every later page of the tab, and every tab it opens). The rest of this file
 * only tells the agent so, and keeps the tab's address and title to this process.
 */

/**
 * Hands a tab over to the owner for a card payment on `shop`, for the rest of its life: its live
 * connections close now, and none can be made again.
 * @param {Pick<import("./browser-manager.cjs").BrowserTab, "cardShop" | "guest">} tab
 * @param {string} shop
 */
function handOverTab(tab, shop) {
  tab.cardShop = shop;
  if (tab.guest) handOver(tab.guest);
}

/**
 * Arden pays only in a tab no other site can steer. A tab keeps a handle on the tab it opened, and
 * the opened tab on its opener: with it, a page from another site can send the payment tab
 * elsewhere between Arden's last check and a keystroke. So a checkout is refused while the tab's
 * opener, or a tab it opened, is open on a site other than the shop. (Within the shop's own site
 * the handle reaches only the shop, which gets the card anyway.)
 * @param {Pick<import("./browser-tool-host.cjs").BrowserToolManager, "listTabs" | "requireTab">} manager
 * @param {Pick<import("./browser-manager.cjs").BrowserTab, "id" | "openerTabId">} tab
 * @param {string} shop
 */
function steeredByAnotherSite(manager, tab, shop) {
  /** @param {string} ref */
  const tabOf = (ref) => {
    try {
      return manager.requireTab(ref);
    } catch {
      return undefined;
    }
  };
  const related = [
    ...(tab.openerTabId === null ? [] : [tabOf(tab.openerTabId)]),
    ...manager
      .listTabs()
      .map((shown) => tabOf(shown.tab_ref))
      .filter((other) => other?.openerTabId === tab.id)
  ];
  return related.some((other) => {
    const guest = other?.guest;
    if (!guest || guest.isDestroyed()) return false;
    const url = guest.getURL();
    return !URL.canParse(url) || new URL(url).origin !== shop;
  });
}

const REFUSED =
  "Arden typed a card in this tab, so the tab belongs to the user now: Arden cannot read or use it, only close it. Ask the user whether the payment went through and what the shop shows.";

/**
 * The one check for a handed-over tab, default deny: every operation that names such a tab is
 * refused, whatever it is, except closing it.
 * @param {Pick<import("./browser-tool-host.cjs").BrowserToolManager, "requireTab">} manager
 * @param {import("./browser-tool-host.cjs").BrowserOperation} operation
 */
function refuseHandedOver(manager, operation) {
  if (operation.type === "close" || !("tabRef" in operation)) return;
  if (typeof operation.tabRef !== "string") return;
  let tab;
  try {
    tab = manager.requireTab(operation.tabRef);
  } catch {
    return;
  }
  if (tab.cardShop !== null) throw new BrowserToolHostError("browser_action_failed", REFUSED);
}

/**
 * A tab as the agent and the engine may see it: a handed-over tab shows only that it is a payment
 * tab and its shop's site, never its address, title, icon or a permission request.
 * @param {import("./browser-manager.cjs").PublicTab} shown
 * @param {Pick<import("./browser-manager.cjs").BrowserTab, "cardShop"> | undefined} tab
 */
function agentTabView(shown, tab) {
  if (!tab || tab.cardShop === null) return shown;
  const site = URL.canParse(tab.cardShop) ? new URL(tab.cardShop) : undefined;
  return {
    ...shown,
    title: site ? `Payment tab at ${site.host}` : "Payment tab",
    url: site ? site.origin : "about:blank",
    favicon_url: null,
    permission_request: null
  };
}

/**
 * The browser manager the agent's tool host uses: the same manager, except that the tabs it lists
 * pass through `agentTabView`.
 * @template {Pick<import("./browser-tool-host.cjs").BrowserToolManager, "listTabs" | "requireTab">} M
 * @param {M} manager
 * @returns {M}
 */
function agentManager(manager) {
  return new Proxy(manager, {
    get(target, property) {
      if (property === "listTabs")
        return (/** @type {string | null | undefined} */ sessionRef) =>
          target.listTabs(sessionRef).map((shown) => {
            let tab;
            try {
              tab = target.requireTab(shown.tab_ref);
            } catch {
              tab = undefined;
            }
            return agentTabView(shown, tab);
          });
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

module.exports = { agentManager, handOverTab, refuseHandedOver, steeredByAnotherSite };
