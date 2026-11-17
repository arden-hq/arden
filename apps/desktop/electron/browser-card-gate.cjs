const { BrowserToolHostError } = require("./browser-tool-errors.cjs");

/**
 * Once Arden has typed any character of a card in a tab, that tab belongs to the owner for the
 * rest of its life (owner, 2026-11-17: "the agent must never see it"). The agent can do one thing
 * with it: close it. Every other operation is refused here, before any browser tool is asked, and
 * no address or title of the tab leaves this process (`agentTabView`). A tab the page opens from
 * such a tab is handed over too (`browser-manager.cjs`). Arden therefore cannot confirm a payment:
 * the owner looks at the browser.
 *
 * The table has an entry for every browser operation, so a new one cannot ship without a decision
 * (a test fails while one is missing).
 */

/** @typedef {import("./browser-tool-host.cjs").BrowserOperation} BrowserOperation */

/**
 * The browser tool reads a wait whose first argument is not a number as a selector, and a
 * selector can ask a yes-or-no question about a field's value. So a wait for a time takes
 * digits only, and a wait for a load takes one of the three states the tool knows. The parser
 * holds every tab to these two rules; the gate checks them again for a card tab.
 */
const WAIT_MILLISECONDS = /^\d{1,5}$/;
const LOAD_STATES = new Set(["load", "domcontentloaded", "networkidle"]);

/** @param {unknown} value */
const isWaitTime = (value) => typeof value === "string" && WAIT_MILLISECONDS.test(value);
/** @param {unknown} value */
const isLoadState = (value) => typeof value === "string" && LOAD_STATES.has(value);

/**
 * One entry for every browser operation: whether it may run in a tab handed over to the owner.
 * @type {Record<BrowserOperation["type"], boolean>}
 */
const HANDED_OVER = {
  close: true,
  tabs: false,
  open: false,
  snapshot: false,
  target: false,
  screenshot: false,
  pointer: false,
  act: false,
  upload: false,
  wait: false,
  permission: false,
  site_secrets: false,
  card_frame: false,
  card_checkout: false
};

const REFUSED =
  "Arden typed a card in this tab, so the tab belongs to the user now: Arden cannot read or use it, only close it. Ask the user whether the payment went through and what the shop shows.";

/** Every action of `browser_act` the host takes. */
const ACTIONS = new Set(
  /** @type {const} */ ([
    "click",
    "dblclick",
    "hover",
    "focus",
    "fill",
    "type",
    "press",
    "select",
    "check",
    "uncheck",
    "scroll"
  ])
);

/** Every browser operation the host takes; the parser refuses any other, and the table above has an entry for each. */
const OPERATION_TYPES = new Set([
  "pointer",
  "tabs",
  "open",
  "close",
  "snapshot",
  "target",
  "screenshot",
  "act",
  "upload",
  "wait",
  "permission",
  "site_secrets",
  "card_frame",
  "card_checkout"
]);

/**
 * Refuses every operation on a tab handed over to the owner but closing it. Operations on other
 * tabs pass untouched.
 * @param {Pick<import("./browser-tool-host.cjs").BrowserToolManager, "requireTab">} manager
 * @param {BrowserOperation} operation
 */
function passCardTabGate(manager, operation) {
  const tabRef = "tabRef" in operation ? operation.tabRef : undefined;
  if (typeof tabRef !== "string") return;
  let tab;
  try {
    tab = manager.requireTab(tabRef);
  } catch {
    return;
  }
  if (tab.cardTyped) passGate(operation);
}

/** @param {BrowserOperation} operation */
function passGate(operation) {
  const type = /** @type {string} */ (operation.type);
  if (
    !Object.hasOwn(HANDED_OVER, type) ||
    !HANDED_OVER[/** @type {keyof typeof HANDED_OVER} */ (type)]
  )
    throw new BrowserToolHostError("browser_action_failed", REFUSED);
}

/**
 * Whether a new tab starts handed over to the owner: a tab the page of a handed-over tab opens is.
 * @param {Pick<import("./browser-manager.cjs").BrowserTab, "cardTyped" | "cardShop"> | undefined} opener
 */
function handedOverFrom(opener) {
  return { cardTyped: opener?.cardTyped ?? false, cardShop: opener?.cardShop ?? null };
}

/**
 * A tab as the agent and the engine may see it: a tab handed over to the owner shows only that it
 * is a payment tab and its shop's site, never its address, title, icon or a permission request.
 * @param {import("./browser-manager.cjs").PublicTab} shown
 * @param {Pick<import("./browser-manager.cjs").BrowserTab, "cardTyped" | "cardShop"> | undefined} tab
 */
function agentTabView(shown, tab) {
  if (!tab?.cardTyped) return shown;
  const site = tab.cardShop && URL.canParse(tab.cardShop) ? new URL(tab.cardShop) : undefined;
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

module.exports = {
  ACTIONS,
  HANDED_OVER,
  OPERATION_TYPES,
  agentManager,
  handedOverFrom,
  isLoadState,
  isWaitTime,
  passCardTabGate,
  passGate
};
