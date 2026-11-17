const { randomUUID } = require("node:crypto");
const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { originMatches, redactSecrets } = require("./site-secrets.cjs");
const {
  clickPay,
  watchLeaving,
  findCardFields,
  findPayButton,
  focusedCardFrameIs,
  typeCardField
} = require("./browser-card-fill.cjs");
const { checkFocus, topFrameId, typedIntoChecked } = require("./browser-field-check.cjs");
const { handOverTab, steeredByAnotherSite } = require("./browser-card-gate.cjs");
const { cardTitle } = require("./vendor/std.cjs");
const { isRecord } = require("./unknown.cjs");

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function record(value) {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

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
 * What a tool result must not show: the saved passwords typed into the tab's current page. A card
 * is never matched against text: the tab it is typed in is handed over to the owner before the
 * first character, and the agent gets nothing from it (`browser-card-gate.cjs`).
 * @param {string} text @param {readonly string[]} values
 */
const scrub = (text, values) => redactSecrets(text, values);

const SCREENSHOT_REFUSED =
  "Arden typed a saved secret on this page, so it takes no screenshot of it until the page loads again. Use browser_snapshot instead.";

const MARK_WORLD = 7_313;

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
 * @param {readonly string[]} secrets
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
 * @param {readonly string[]} secrets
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
  const topFrame = await topFrameId(debuggerApi);
  const focus =
    topFrame === undefined
      ? { facts: null, element: undefined }
      : await checkFocus(debuggerApi, topFrame, undefined);
  const focused = focus.facts;
  if (!originMatches(origin, pageOrigin()) || !originMatches(origin, focused?.origin)) {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.origin);
  }
  if (focused?.field !== "input" || focused.password !== true) {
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
  const landed = typed && (await typedIntoChecked(debuggerApi, undefined, focus.element, value));
  if (!landed || !present) {
    throw new BrowserToolHostError(
      "browser_action_outcome_unknown",
      "Arden started typing the saved secret but could not confirm it went into the password field. Take a fresh interactive snapshot; do not repeat it blindly.",
      { outcomeUnknown: true }
    );
  }
}

/**
 * @param {{
 *   manager: Pick<import("./browser-tool-host.cjs").BrowserToolManager, "listTabs" | "selectTab" | "requireTab">,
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
  /** @typedef {{ values: Set<string>, token: string, held: boolean, epoch: number }} Mark */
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

  /** @param {import("./browser-manager.cjs").BrowserTab} tab @param {string} value @param {string} token */
  const mark = (tab, value, token) => {
    const guest = tab.guest;
    if (!guest) return;
    let current = marks.get(guest);
    if (!current) {
      /** @type {Mark} */
      const created = { values: new Set(), token, held: true, epoch: 0 };
      current = created;
      marks.set(guest, created);
      guest.on("did-navigate", () => void settle(guest, created));
    }
    current.values.add(value);
    current.epoch += 1;
    current.held = true;
  };

  /** @param {import("./browser-manager.cjs").BrowserTab} tab @returns {string[]} */
  const typedInto = (tab) => {
    const current = tab.guest ? marks.get(tab.guest) : undefined;
    return current?.held ? [...current.values] : [];
  };

  /** @param {unknown} sessionId @param {unknown} tabRef @returns {string[]} */
  const typedIntoRef = (sessionId, tabRef) => {
    if (typeof sessionId !== "string" || typeof tabRef !== "string") return [];
    try {
      return typedInto(requireTab(sessionId, tabRef));
    } catch {
      return [];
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
   * The checkout with a saved card, in one call. While the agent's connection is still there,
   * Arden finds every card field and the Pay button by the agent's refs and checks each field
   * (approval, place, frame, kind); nothing is typed. Then the tab is handed over to the owner:
   * the agent's connection and its agent-browser process are gone, and none can be made again,
   * before the first character of the card. Last, with its own debugger only, Arden types the
   * fields and clicks Pay. The values never leave this process.
   * @param {string} sessionId
   * @param {import("./browser-card-fill.cjs").CardCheckout} operation
   * @param {AbortSignal | undefined} signal
   */
  const checkout = async (sessionId, operation, signal) => {
    const { tab, origin } = checkedTab(sessionId, operation);
    const payments = cardPayments();
    const guest = tab.guest;
    const approval = () =>
      payments && guest ? payments.grantFor(guest, tabOrigin(tab), operation.card) : undefined;
    const grant = approval();
    if (!payments || !guest || grant === undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "No payment with this card is open on this tab, so nothing was typed. Ask with vault_pay first; an approval lasts 10 minutes and ends when the tab leaves the shop."
      );
    }
    const saved = await payments.resolveCard(operation.card).catch(() => undefined);
    if (saved === undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "That card is no longer saved or has expired, so nothing was typed. Tell the user."
      );
    }
    if (steeredByAnotherSite(manager, tab, origin)) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "A tab on another site opened this tab or was opened from it, and could send it elsewhere while Arden types, so nothing was typed. Open the checkout address in a new tab with browser_open, ask with vault_pay there, and pay in that tab."
      );
    }
    tab.revision += 1;
    const fields = await findCardFields({
      adapter,
      tab,
      shop: origin,
      grant,
      fields: operation.fields,
      signal
    });
    const pay = await findPayButton({ adapter, tab, payRef: operation.payRef, signal });
    // The handover, before the first character: from here the agent can only close the tab.
    handOverTab(tab, origin);
    try {
      await adapter.endSession(tab.id);
    } catch {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "Arden's browser connection is not ready, so nothing was typed. Take a fresh snapshot and retry."
      );
    }
    const token = tokenFor(tab);
    /** Types each kept field and clicks Pay, stopping before the next keystroke if the page leaves. */
    const typeAndPay = async (/** @type {() => boolean} */ left) => {
      for (const kept of fields) {
        // The approval is checked again right before each field: it may have run out meanwhile.
        if (approval() !== grant) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            "The payment's approval ended before Arden typed every card field. Ask the user whether to pay again."
          );
        }
        await typeCardField({
          tab,
          shop: origin,
          pageOrigin: () => tabOrigin(tab),
          grant,
          card: saved.card,
          kept,
          beforeTyping: () => plantMark(guest, token),
          confirm: () =>
            readMark(guest).then(
              (found) => found === token,
              () => false
            ),
          left
        });
      }
      await clickPay(tab, pay, left);
    };
    const leaving = watchLeaving(guest);
    try {
      await typeAndPay(leaving.left);
    } finally {
      leaving.stop();
    }
    // The owner sees the payment tab in the browser pane; this does not take focus from another app.
    try {
      manager.selectTab(tab.id);
    } catch {}
    const site = new URL(origin).host;
    return {
      result: `Arden typed the card and clicked Pay on ${site}. Arden cannot read or use that tab any more. The user sees it in the browser. Ask the user whether the payment went through, and what the shop says if it asks for anything more (for example a code from the bank).`,
      preview: `Card typed on ${site}`,
      data: { card: cardTitle(saved.entry), shop: site }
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
      onTyped: () => mark(tab, value, token)
    });
    const current = manager.listTabs(sessionId).find((item) => item.tab_ref === tab.id);
    return {
      result: `Typed the saved secret ${operation.secret} into the password field. Nothing was submitted.\n\nTab: ${tab.id}`,
      preview: "Browser fill",
      data: { tab: current, secret: operation.secret }
    };
  };

  /**
   * Whether the tab's focused card field sits in a frame from `frame`, placed directly in the
   * shop's page: checked before the "Give your card to …?" card is raised.
   * @param {string} sessionId @param {{ tabRef: string, shop: string, frame: string }} operation
   */
  const cardFrame = async (sessionId, operation) => {
    const tab = requireTab(sessionId, operation.tabRef);
    const matches =
      tabOrigin(tab) === operation.shop &&
      (await focusedCardFrameIs(tab, operation.shop, operation.frame));
    return {
      result: matches
        ? `The focused card field is in a frame from ${operation.frame}, directly in ${operation.shop}.`
        : `The focused card field is not in a frame from ${operation.frame} directly in ${operation.shop}.`,
      preview: matches ? "Payment frame checked" : "Payment frame not found",
      data: { matches }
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
      if (operation.type === "card_checkout") return checkout(sessionId, operation, signal);
      if (operation.type === "card_frame") return cardFrame(sessionId, operation);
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
      const secrets = () => [...before, ...typedIntoRef(sessionId, tabRef)];
      let output;
      try {
        output = await run();
      } catch (cause) {
        const values = secrets();
        if (values.length === 0) throw cause;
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
      if (values.length === 0) return output;
      return {
        ...output,
        result: scrub(output.result, values),
        preview: scrub(output.preview, values),
        ...(output.data === undefined ? {} : { data: redactRecord(output.data, values) })
      };
    },
    /**
     * Prepares a page read of a tab before it is cut to size, so a cut cannot leave part of a
     * typed password behind.
     * @param {import("./browser-manager.cjs").BrowserTab} tab
     * @param {unknown} page
     */
    scrubPage: (tab, page) => {
      const values = typedInto(tab);
      return values.length === 0 ? page : redactValue(page, values);
    }
  });
}

module.exports = { createSiteSecretTools };
