const { BrowserToolHostError } = require("./browser-tool-errors.cjs");

/**
 * The one gate for a tab a card was typed into, for the tab's whole life: default deny. Every
 * browser operation the agent sends for such a tab passes here first, and only what this table
 * lists goes through. A new operation or action is refused until it is given an entry here (a
 * test fails while one is missing). The table is the only place the card-tab rules live: no
 * screenshot, no typing, no selector, script, URL, file or coordinates.
 *
 * What may go through, and why it cannot read the card back:
 * - a snapshot of the whole page (no scope selector): text field values are left out and the
 *   number scrubbed before the model sees it;
 * - a click on an element by a ref from a snapshot, the keys Enter, Tab and Escape, a scroll;
 * - the card checkout (it checks the open approval itself), whose fields and Pay button come by
 *   ref from the snapshot taken before the card was typed;
 * - a wait for a duration, for the page to load, or for its address;
 * - closing the tab, listing tabs, and the main process's own payment-frame check.
 */

/** @typedef {import("./browser-tool-host.cjs").BrowserOperation} BrowserOperation */
/** @typedef {(operation: any) => boolean} Allow */

const ALLOWED_KEYS = new Set(["Enter", "Tab", "Escape"]);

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
 * One entry for every action of `browser_act`: whether it may run in a card tab.
 * @type {Record<import("./browser-tool-host.cjs").BrowserActOperation["action"], Allow>}
 */
const ACT_RULES = {
  click: (operation) =>
    operation.target?.nodeRef !== undefined && operation.target.kind === undefined,
  press: (operation) => typeof operation.value === "string" && ALLOWED_KEYS.has(operation.value),
  scroll: (operation) => operation.target === undefined && operation.value === undefined,
  fill: () => false,
  dblclick: () => false,
  hover: () => false,
  focus: () => false,
  type: () => false,
  select: () => false,
  check: () => false,
  uncheck: () => false
};

/**
 * One entry for every browser operation.
 * @type {Record<BrowserOperation["type"], Allow>}
 */
const OPERATION_RULES = {
  tabs: () => true,
  close: () => true,
  card_frame: () => true,
  card_checkout: () => true,
  site_secrets: () => true,
  snapshot: (operation) => operation.scope === undefined,
  act: (operation) => {
    const rule = Object.hasOwn(ACT_RULES, operation.action)
      ? ACT_RULES[/** @type {keyof typeof ACT_RULES} */ (operation.action)]
      : undefined;
    return rule !== undefined && rule(operation);
  },
  wait: (operation) =>
    (operation.condition === "time" && isWaitTime(operation.value)) ||
    (operation.condition === "load" && isLoadState(operation.value)) ||
    operation.condition === "url",
  open: () => false,
  screenshot: () => false,
  target: () => false,
  pointer: () => false,
  upload: () => false,
  permission: () => false
};

const REFUSED =
  "Arden typed a card in this tab, so in it Arden only takes whole-page snapshots (once no form holds the card), clicks elements by ref, presses Enter, Tab or Escape, scrolls, waits for the page, runs vault_checkout and closes the tab. Finish the payment with those, or tell the user what the shop still asks for.";

/** Every action of `browser_act` the host takes; the table above has an entry for each. */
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
 * Refuses an operation on a tab a card was typed into, for the tab's whole life, unless the
 * table allows it. Operations on other tabs pass untouched.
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
  const rule = Object.hasOwn(OPERATION_RULES, type)
    ? OPERATION_RULES[/** @type {keyof typeof OPERATION_RULES} */ (type)]
    : undefined;
  if (rule === undefined || !rule(operation))
    throw new BrowserToolHostError("browser_action_failed", REFUSED);
}

module.exports = {
  ACTIONS,
  ACT_RULES,
  OPERATION_RULES,
  OPERATION_TYPES,
  isLoadState,
  isWaitTime,
  passCardTabGate,
  passGate
};
