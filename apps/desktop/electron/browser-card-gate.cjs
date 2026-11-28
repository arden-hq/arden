const { handOver } = require("./browser-cdp-adapter.ts");
const { BLANK_PAGE } = require("./browser-url-policy.cjs");
const { BrowserToolHostError } = require("./browser-tool-errors.cjs");
const { OPERATION_TYPE } = require("./browser-tool-operation.cjs");

/**
 * @typedef {Pick<import("./browser-tab.cjs").BrowserTab, "openerTabId"> & { guest: Pick<import("electron").WebContents, "isDestroyed" | "getURL"> | null }} SteeringTab
 * @typedef {{
 *   listTabs(sessionRef?: string | null): { tab_ref: string }[],
 *   requireTab(tabRef: string): SteeringTab | undefined,
 * }} SteeringManager
 * @typedef {{
 *   listTabs: import("./browser-tool-host.cjs").BrowserToolManager["listTabs"],
 *   requireTab(tabRef: string): Pick<import("./browser-tab.cjs").BrowserTab, "cardShop"> | undefined,
 * }} AgentViewManager
 */

/**
 * @param {Pick<import("./browser-tab.cjs").BrowserTab, "cardShop"> & { guest: object | null }} tab
 * @param {string} shop
 */
function handOverTab(tab, shop) {
  tab.cardShop = shop;
  if (tab.guest) handOver(tab.guest);
}

/**
 * @param {SteeringManager} manager
 * @param {Pick<import("./browser-tab.cjs").BrowserTab, "id" | "openerTabId">} tab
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
 * @param {Pick<import("./browser-tool-host.cjs").BrowserToolManager, "requireTab">} manager
 * @param {import("./browser-tool-operation.cjs").BrowserOperation} operation
 */
function refuseHandedOver(manager, operation) {
  if (operation.type === OPERATION_TYPE.close || !("tabRef" in operation)) return;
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
 * @param {import("./browser-tab.cjs").PublicTab} shown
 * @param {Pick<import("./browser-tab.cjs").BrowserTab, "cardShop"> | undefined} tab
 */
function agentTabView(shown, tab) {
  if (!tab || tab.cardShop === null) return shown;
  const site = URL.canParse(tab.cardShop) ? new URL(tab.cardShop) : undefined;
  return {
    ...shown,
    title: site ? `Payment tab at ${site.host}` : "Payment tab",
    url: site ? site.origin : BLANK_PAGE,
    favicon_url: null,
    permission_request: null
  };
}

/**
 * @template {AgentViewManager} M
 * @param {M} manager
 * @returns {M}
 */
function agentManager(manager) {
  /** @type {ReadonlyMap<string | symbol, unknown>} */
  const overrides = new Map([
    [
      "listTabs",
      (/** @type {string | null | undefined} */ sessionRef) =>
        manager.listTabs(sessionRef).map((shown) => {
          let tab;
          try {
            tab = manager.requireTab(shown.tab_ref);
          } catch {
            tab = undefined;
          }
          return agentTabView(shown, tab);
        })
    ]
  ]);
  return new Proxy(manager, {
    get(target, property) {
      if (overrides.has(property)) return overrides.get(property);
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

module.exports = { agentManager, handOverTab, refuseHandedOver, steeredByAnotherSite };
