const { randomUUID } = require("node:crypto");
const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { originMatches, redactSecrets } = require("./site-secrets.cjs");
const { typeCardField } = require("./browser-card-fill.cjs");
const { cardNumberSpellings, cardTitle } = require("./vendor/std.cjs");
const { isRecord } = require("./unknown.cjs");

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function record(value) {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

const FOCUSED_FIELD_CHECK = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement)
    element = element.shadowRoot.activeElement;
  const origin = window.location.origin;
  if (!element || element === document.body || element === document.documentElement)
    return { origin, field: "none" };
  if (["IFRAME", "FRAME", "OBJECT", "EMBED"].includes(element.tagName))
    return { origin, field: "frame" };
  if (
    element.tagName !== "INPUT" ||
    String(element.type).toLowerCase() !== "password" ||
    element.disabled ||
    element.readOnly
  )
    return { origin, field: "other" };
  element.select();
  return { origin, field: "password" };
})()`;

const SECRET_REFUSALS = {
  origin:
    "The page is no longer on the site this secret was saved for, so nothing was typed. Take a fresh snapshot.",
  frame:
    "The field is inside an embedded frame, so Arden did not type the secret. The user can sign in with Take control.",
  field:
    "Arden types a saved secret only into a password field, so nothing was typed. Target the password field from a fresh snapshot.",
  user: "The user took control of this tab, so nothing was typed.",
  unavailable:
    "Arden's browser connection is not ready, so nothing was typed. Take a fresh snapshot and retry."
};

const TYPING_REFUSED =
  "Arden did not type this text, so nothing was changed. Take a fresh interactive snapshot, or ask the user to type it with Take control.";

/**
 * After a card field is typed, a key press may only be one that types nothing (Enter, Tab, an
 * arrow), never a character or a key that makes one (Digit1, KeyA, Numpad7): otherwise the agent could put numbers of its choosing in the page and see which one
 * the security code's scrub hides.
 * @param {string} key
 */
const namedKey = (key) => TYPES_NOTHING.has(key);
const TYPES_NOTHING = new Set([
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown"
]);

/**
 * Hides a typed card's security code where it stands alone (no letter or digit right before or
 * after it), so a longer number or an id that contains the same digits is left as it is.
 * @param {string} text @param {readonly string[]} codes
 */
function redactCodes(text, codes) {
  return codes.reduce(
    (current, code) =>
      current.replace(new RegExp(`(?<![0-9A-Za-z])${code}(?![0-9A-Za-z])`, "g"), "[saved secret]"),
    text
  );
}

/**
 * Hides a typed card number however the page spaces it: its digits in order, with up to three
 * characters that are neither a letter nor a digit between any two (spaces of any kind, dashes,
 * dots), and no digit right before or after.
 * @param {string} text @param {readonly string[]} numbers
 */
function redactNumbers(text, numbers) {
  return numbers.reduce(
    (current, number) =>
      current.replace(
        new RegExp(`(?<![0-9])${[...number].join("[^0-9A-Za-z]{0,3}")}(?![0-9])`, "gu"),
        "[saved secret]"
      ),
    text
  );
}

/** @param {string} text @param {{ values: readonly string[], codes: readonly string[] }} typed */
const scrub = (text, typed) =>
  redactCodes(
    redactNumbers(
      redactSecrets(text, typed.values),
      typed.values.filter((value) => /^[0-9]{12,19}$/.test(value))
    ),
    typed.codes
  );

const SCREENSHOT_REFUSED =
  "Arden typed a saved secret on this page, so it takes no screenshot of it until the page loads again. Use browser_snapshot instead.";

const MARK_WORLD = 7_313;

/** @type {Record<import("./browser-tool-host.cjs").CardFill["field"], string>} */
const CARD_FIELD_WORDS = {
  number: "number",
  expiry: "expiry",
  security_code: "security code",
  name: "name on card"
};
const MARK_KEY = "__ardenSecretMark";

/**
 * @param {import("electron").WebContents} contents
 * @param {string} token
 */
async function plantMark(contents, token) {
  await contents.executeJavaScriptInIsolatedWorld(MARK_WORLD, [
    { code: `globalThis.${MARK_KEY} = ${JSON.stringify(token)};` }
  ]);
}

/**
 * @param {import("electron").WebContents} contents
 * @returns {Promise<unknown>}
 */
function readMark(contents) {
  return contents.executeJavaScriptInIsolatedWorld(MARK_WORLD, [
    { code: `globalThis.${MARK_KEY}` }
  ]);
}

/**
 * @param {unknown} value
 * @param {{ values: readonly string[], codes: readonly string[] }} secrets
 * @returns {unknown}
 */
function redactValue(value, secrets) {
  if (typeof value === "string") return scrub(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  const input = record(value);
  return input ? redactRecord(input, secrets) : value;
}

/**
 * @param {Record<string, unknown>} input
 * @param {{ values: readonly string[], codes: readonly string[] }} secrets
 * @returns {Record<string, unknown>}
 */
function redactRecord(input, secrets) {
  return Object.fromEntries(
    Object.entries(input).map(([key, item]) => [key, redactValue(item, secrets)])
  );
}

/**
 * @param {{
 *   adapter: import("./browser-tool-host.cjs").BrowserToolAdapter,
 *   tab: import("./browser-manager.cjs").BrowserTab,
 *   origin: string,
 *   pageOrigin: () => string,
 *   value: string,
 *   nodeRef: string,
 *   signal: AbortSignal | undefined,
 *   token: string,
 *   onTyped: () => void,
 * }} input
 */
async function typeSiteSecret({
  adapter,
  tab,
  origin,
  pageOrigin,
  value,
  nodeRef,
  signal,
  token,
  onTyped
}) {
  const click = await adapter
    .execute(tab.id, "click", [nodeRef], { signal, timeoutMs: 10_000 })
    .catch(() => undefined);
  const miss = targetMiss(click);
  if (miss !== undefined) {
    throw new BrowserToolHostError(
      "browser_action_failed",
      `Nothing was typed: ${safeDetail(miss, "no element matched the target").slice(0, 600)} Take a fresh interactive snapshot.`
    );
  }
  const contents = tab.guest;
  const debuggerApi = contents && !contents.isDestroyed() ? contents.debugger : null;
  if (!contents || !debuggerApi?.isAttached()) {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.unavailable);
  }
  if (tab.ownership !== "agent") {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.user);
  }
  const checked = await debuggerApi
    .sendCommand("Runtime.evaluate", { expression: FOCUSED_FIELD_CHECK, returnByValue: true })
    .catch(() => undefined);
  const focused = record(record(record(checked)?.result)?.value);
  if (!originMatches(origin, pageOrigin()) || !originMatches(origin, focused?.origin)) {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.origin);
  }
  if (focused?.field !== "password") {
    throw new BrowserToolHostError(
      "browser_action_failed",
      focused?.field === "frame" ? SECRET_REFUSALS.frame : SECRET_REFUSALS.field
    );
  }
  if (tab.ownership !== "agent") {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.user);
  }
  try {
    await plantMark(contents, token);
  } catch {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.unavailable);
  }
  let typed = false;
  try {
    await debuggerApi.sendCommand("Input.insertText", { text: value });
    typed = true;
  } catch {
  } finally {
    onTyped();
  }
  const present = await readMark(contents).then(
    (found) => found === token,
    () => false
  );
  if (!typed || !present) {
    throw new BrowserToolHostError(
      "browser_action_outcome_unknown",
      "Arden started typing the saved secret but could not confirm it. Take a fresh interactive snapshot; do not repeat it blindly.",
      { outcomeUnknown: true }
    );
  }
}

/**
 * @param {{
 *   manager: Pick<import("./browser-tool-host.cjs").BrowserToolManager, "listTabs">,
 *   adapter: import("./browser-tool-host.cjs").BrowserToolAdapter,
 *   siteSecrets: () => import("./browser-tool-host.cjs").BrowserSiteSecrets | null,
 *   requireTab: (sessionId: string, tabRef: string) => import("./browser-manager.cjs").BrowserTab,
 *   tabOrigin: (tab: import("./browser-manager.cjs").BrowserTab) => string,
 *   onTypedSecret: (notice: { sessionId: string, origin: string }) => void,
 *   cardPayments?: () => import("./browser-tool-host.cjs").BrowserCardPayments | null,
 * }} options
 */
function createSiteSecretTools({
  manager,
  adapter,
  siteSecrets,
  requireTab,
  tabOrigin,
  onTypedSecret,
  cardPayments = () => null
}) {
  /** @typedef {{ values: Set<string>, codes: Set<string>, card: boolean, token: string, held: boolean, epoch: number }} Mark */
  /** @type {WeakMap<import("electron").WebContents, Mark>} */
  const marks = new WeakMap();
  /** @type {Set<string>} */
  const stopped = new Set();

  /** @param {import("electron").WebContents} guest @param {Mark} current */
  const settle = async (guest, current) => {
    current.epoch += 1;
    const epoch = current.epoch;
    current.held = true;
    let found;
    try {
      found = await readMark(guest);
    } catch {
      if (current.epoch === epoch) current.held = !guest.isDestroyed();
      return;
    }
    if (current.epoch !== epoch) return;
    current.held = found === current.token;
  };

  /** @param {import("./browser-manager.cjs").BrowserTab} tab @returns {string} */
  const tokenFor = (tab) => {
    const existing = tab.guest ? marks.get(tab.guest) : undefined;
    return existing?.token ?? randomUUID();
  };

  /**
   * @param {import("./browser-manager.cjs").BrowserTab} tab
   * @param {{ values: readonly string[], codes?: readonly string[], card?: boolean }} typed
   * @param {string} token
   */
  const mark = (tab, typed, token) => {
    const guest = tab.guest;
    if (!guest) return;
    let current = marks.get(guest);
    if (!current) {
      /** @type {Mark} */
      const created = {
        values: new Set(),
        codes: new Set(),
        card: false,
        token,
        held: true,
        epoch: 0
      };
      current = created;
      marks.set(guest, created);
      guest.on("did-navigate", () => void settle(guest, created));
    }
    for (const value of typed.values) current.values.add(value);
    for (const code of typed.codes ?? []) current.codes.add(code);
    if (typed.card === true) current.card = true;
    current.epoch += 1;
    current.held = true;
  };

  /** @param {import("./browser-manager.cjs").BrowserTab} tab @returns {string[]} */
  const typedInto = (tab) => {
    const current = tab.guest ? marks.get(tab.guest) : undefined;
    return current?.held ? [...current.values] : [];
  };

  /** @param {import("./browser-manager.cjs").BrowserTab} tab */
  const cardTypedInto = (tab) => {
    const current = tab.guest ? marks.get(tab.guest) : undefined;
    return current?.held === true && current.card;
  };

  /**
   * @param {unknown} sessionId @param {unknown} tabRef
   * @returns {{ values: string[], codes: string[] }}
   */
  const typedIntoRef = (sessionId, tabRef) => {
    if (typeof sessionId !== "string" || typeof tabRef !== "string")
      return { values: [], codes: [] };
    try {
      const tab = requireTab(sessionId, tabRef);
      const current = tab.guest ? marks.get(tab.guest) : undefined;
      return {
        values: typedInto(tab),
        codes: current?.held ? [...current.codes] : []
      };
    } catch {
      return { values: [], codes: [] };
    }
  };

  /**
   * The tab an approved fill acts on: still on the snapshot's profile, site and revision.
   * @param {string} sessionId
   * @param {{ tabRef: string, profileRef: string, origin: string, expectedRevision: number }} operation
   */
  const checkedTab = (sessionId, operation) => {
    const tab = requireTab(sessionId, operation.tabRef);
    const origin = tabOrigin(tab);
    if (tab.profileId !== operation.profileRef || origin !== operation.origin) {
      throw new BrowserToolHostError(
        "browser_grant_mismatch",
        "The approved browser profile or site no longer matches this tab, so nothing was typed. Take a fresh snapshot."
      );
    }
    if (tab.revision !== operation.expectedRevision) {
      throw new BrowserToolHostError(
        "stale_browser_snapshot",
        "The page changed since its interactive snapshot, so nothing was typed. Take a fresh snapshot.",
        { retryable: true }
      );
    }
    return { tab, origin };
  };

  /**
   * Types one field of a saved card. Needs the owner's open approval for this card on this tab
   * (Touch ID on the pay card); the value never leaves this process, and once it is typed the tab
   * is marked like a password's: no screenshot, no other typing, and the number in every spelling
   * and the security code scrubbed from what the agent reads.
   * @param {string} sessionId
   * @param {{ tabRef: string, profileRef: string, origin: string, expectedRevision: number, card: import("./browser-tool-host.cjs").CardFill, target: { nodeRef: string } }} operation
   * @param {AbortSignal | undefined} signal
   */
  const fillCard = async (sessionId, operation, signal) => {
    const { tab, origin } = checkedTab(sessionId, operation);
    const payments = cardPayments();
    const guest = tab.guest;
    const grant =
      payments && guest ? payments.grantFor(guest, origin, operation.card.id) : undefined;
    if (!payments || !guest || grant === undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "No payment with this card is open on this tab, so nothing was typed. Ask with vault_pay first; an approval lasts 10 minutes and ends when the tab leaves the shop."
      );
    }
    const saved = await payments.resolveCard(operation.card.id).catch(() => undefined);
    if (saved === undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "That card is no longer saved or has expired, so nothing was typed. Tell the user."
      );
    }
    tab.revision += 1;
    const token = tokenFor(tab);
    const typed = {
      values: [...cardNumberSpellings(saved.card.number)],
      codes: [saved.card.securityCode],
      card: true
    };
    await typeCardField({
      adapter,
      tab,
      shop: origin,
      pageOrigin: () => tabOrigin(tab),
      grant,
      card: saved.card,
      field: operation.card.field,
      nodeRef: operation.target.nodeRef,
      signal,
      beforeTyping: () => plantMark(guest, token),
      onTyped: () => mark(tab, typed, token),
      confirm: () =>
        readMark(guest).then(
          (found) => found === token,
          () => false
        )
    });
    const current = manager.listTabs(sessionId).find((item) => item.tab_ref === tab.id);
    const title = cardTitle(saved.entry);
    const what = CARD_FIELD_WORDS[operation.card.field];
    return {
      result: `Typed the ${title}'s ${what} into the card field. Nothing was submitted.\n\nTab: ${tab.id}`,
      preview: "Browser fill",
      data: { tab: current, card: title, field: operation.card.field }
    };
  };

  /**
   * @param {string} sessionId
   * @param {{ tabRef: string, profileRef: string, origin: string, expectedRevision: number, secret: string, target: { nodeRef: string } }} operation
   * @param {AbortSignal | undefined} signal
   */
  const fill = async (sessionId, operation, signal) => {
    const { tab, origin } = checkedTab(sessionId, operation);
    const store = siteSecrets();
    const value = store
      ? await store.resolve({ pageOrigin: origin, name: operation.secret }).catch(() => undefined)
      : undefined;
    if (value === undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        `No secret named ${operation.secret} is saved for ${origin}, so nothing was typed. Ask the user for it with browser_ask_secret.`
      );
    }
    tab.revision += 1;
    const token = tokenFor(tab);
    await typeSiteSecret({
      adapter,
      tab,
      origin,
      pageOrigin: () => tabOrigin(tab),
      value,
      nodeRef: operation.target.nodeRef,
      signal,
      token,
      onTyped: () => mark(tab, { values: [value] }, token)
    });
    const current = manager.listTabs(sessionId).find((item) => item.tab_ref === tab.id);
    return {
      result: `Typed the saved secret ${operation.secret} into the password field. Nothing was submitted.\n\nTab: ${tab.id}`,
      preview: "Browser fill",
      data: { tab: current, secret: operation.secret }
    };
  };

  /** @param {string} origin */
  const names = async (origin) => {
    const store = siteSecrets();
    const saved = store ? await store.names(origin).catch(() => []) : [];
    // The user name typed with a password is not secret: the agent may type it into the form.
    const listed = store ? await store.list().catch(() => []) : [];
    const users = Object.fromEntries(
      listed.flatMap((entry) =>
        entry.origin === origin && entry.userName !== undefined && saved.includes(entry.name)
          ? [[entry.name, entry.userName]]
          : []
      )
    );
    return {
      result:
        saved.length === 0
          ? `No secrets are saved for ${origin}.`
          : `Saved secrets for ${origin}: ${saved.join(", ")}.`,
      preview: saved.length === 0 ? "No saved secrets" : `${saved.length} saved secrets`,
      data: { origin, names: saved, users }
    };
  };

  return Object.freeze({
    /**
     * @param {string} sessionId
     * @param {import("./browser-tool-host.cjs").BrowserOperation} operation
     * @param {AbortSignal | undefined} signal
     */
    execute: (sessionId, operation, signal) => {
      if (operation.type === "site_secrets") return names(operation.origin);
      if (operation.type === "act" && operation.secret !== undefined) {
        return fill(sessionId, operation, signal);
      }
      if (operation.type === "act" && operation.card !== undefined) {
        return fillCard(sessionId, operation, signal);
      }
      return undefined;
    },
    /** @param {import("./browser-manager.cjs").BrowserTab} tab */
    refuseScreenshot: (tab) => {
      if (typedInto(tab).length > 0) {
        throw new BrowserToolHostError("browser_action_failed", SCREENSHOT_REFUSED);
      }
    },
    /**
     * @param {string} sessionId
     * @param {import("./browser-manager.cjs").BrowserTab} tab
     * @param {{ action: string, value?: string, values?: string[] }} operation
     */
    refuseTypedSecret: async (sessionId, tab, operation) => {
      const typed = [...(operation.values ?? [])];
      if (operation.value !== undefined && operation.action !== "scroll")
        typed.push(operation.value);
      if (
        operation.action === "press" &&
        operation.value !== undefined &&
        !namedKey(operation.value) &&
        cardTypedInto(tab)
      )
        throw new BrowserToolHostError("browser_action_failed", TYPING_REFUSED);
      if (typed.length === 0) return;
      if (stopped.has(sessionId) || (operation.action !== "press" && typedInto(tab).length > 0)) {
        throw new BrowserToolHostError("browser_action_failed", TYPING_REFUSED);
      }
      const origin = tabOrigin(tab);
      const store = siteSecrets();
      const saved = store ? await store.values(origin).catch(() => []) : [];
      if (typed.some((text) => saved.includes(text))) {
        stopped.add(sessionId);
        onTypedSecret({ sessionId, origin });
        throw new BrowserToolHostError("browser_action_failed", TYPING_REFUSED);
      }
    },
    /**
     * @template {{ result: string, preview: string, data?: Record<string, unknown> }} T
     * @param {unknown} sessionId
     * @param {unknown} tabRef
     * @param {() => Promise<T>} run
     * @returns {Promise<T>}
     */
    redact: async (sessionId, tabRef, run) => {
      const before = typedIntoRef(sessionId, tabRef);
      const secrets = () => {
        const after = typedIntoRef(sessionId, tabRef);
        return {
          values: [...before.values, ...after.values],
          codes: [...before.codes, ...after.codes]
        };
      };
      let output;
      try {
        output = await run();
      } catch (cause) {
        const values = secrets();
        if (values.values.length === 0 && values.codes.length === 0) throw cause;
        if (!(cause instanceof BrowserToolHostError)) {
          throw new BrowserToolHostError(
            "browser_internal_error",
            "Arden Desktop browser request failed",
            { retryable: true }
          );
        }
        cause.message = scrub(cause.message, values);
        throw cause;
      }
      const values = secrets();
      if (values.values.length === 0 && values.codes.length === 0) return output;
      return {
        ...output,
        result: scrub(output.result, values),
        preview: scrub(output.preview, values),
        ...(output.data === undefined ? {} : { data: redactRecord(output.data, values) })
      };
    }
  });
}

module.exports = { createSiteSecretTools };
