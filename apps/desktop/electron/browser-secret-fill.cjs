const { randomUUID } = require("node:crypto");
const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { originMatches, redactSecrets } = require("./site-secrets.cjs");
const { focusedCardFrameIs, typeCardField } = require("./browser-card-fill.cjs");
const {
  cardStillInForm,
  checkFocus,
  topFrameId,
  typedIntoChecked
} = require("./browser-field-check.cjs");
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

const CARD_IN_FORM =
  "The card is still in the form, so Arden can't read this page yet. Click Pay with the ref you have, or wait for the page to change.";

const TYPING_REFUSED =
  "Arden did not type this text, so nothing was changed. Take a fresh interactive snapshot, or ask the user to type it with Take control.";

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

/**
 * A page read's accessibility snapshot with the value of every text field left out: the line
 * `- textbox "Security code" [ref=e6]: 737` reads `- textbox "Security code" [ref=e6]`. It does
 * not look at the values, so it tells the model nothing about them.
 * @param {string} text
 */
function withoutFieldValues(text) {
  return text.replace(
    /^(\s*- (?:textbox|searchbox|spinbutton|combobox)\b(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]\n]*\])*):[^\n]*$/gm,
    "$1"
  );
}

/**
 * What a tool result for a tab must not show: the saved passwords typed into its current page, and
 * the numbers of the cards typed anywhere in it (for the tab's whole life). The security code is
 * never matched as text: at 3 or 4 digits that would tell the model which number it is. Page
 * reads of the tab leave every text field's value out instead (`withoutFieldValues`).
 * @typedef {{ values: readonly string[], numbers: readonly string[] }} Typed
 * @param {string} text @param {Typed} typed
 */
const scrub = (text, typed) => redactNumbers(redactSecrets(text, typed.values), typed.numbers);

const SCREENSHOT_REFUSED =
  "Arden typed a saved secret on this page, so it takes no screenshot of it until the page loads again. Use browser_snapshot instead.";

const MARK_WORLD = 7_313;

/** @type {Record<import("./browser-card-fill.cjs").CardFill["field"], string>} */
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
 * @param {Typed} secrets
 * @returns {unknown}
 */
function redactValue(value, secrets) {
  if (typeof value === "string") return scrub(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  const input = record(value);
  return input ? redactRecord(input, secrets) : value;
}

/**
 * @param {unknown} value @param {(text: string) => string} change
 * @returns {unknown}
 */
function mapStrings(value, change) {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  const input = record(value);
  return input
    ? Object.fromEntries(
        Object.entries(input).map(([key, item]) => [key, mapStrings(item, change)])
      )
    : value;
}

/**
 * @param {Record<string, unknown>} input
 * @param {Typed} secrets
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
  /** @typedef {{ values: Set<string>, token: string, held: boolean, epoch: number }} Mark */
  /** @type {WeakMap<import("electron").WebContents, Mark>} */
  const marks = new WeakMap();
  /** @type {Set<string>} */
  const stopped = new Set();
  /**
   * A tab a card was typed into, for the tab's whole life (it survives navigation, Back and
   * Forward, sleep and wake, since it hangs on the tab, not on a page): the numbers to scrub, and
   * the history entries of the pages the card was typed on, removed once the tab leaves them so
   * Back cannot bring the typed values back.
   * @typedef {{ numbers: Set<string>, codes: Set<string>, entries: Set<number>, onTypedPage: boolean, watched: WeakSet<import("electron").WebContents> }} CardHeld
   * @type {WeakMap<import("./browser-manager.cjs").BrowserTab, CardHeld>}
   */
  const cardTabs = new WeakMap();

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
   * @param {{ values: readonly string[] }} typed
   * @param {string} token
   */
  const mark = (tab, typed, token) => {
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
    for (const value of typed.values) current.values.add(value);
    current.epoch += 1;
    current.held = true;
  };

  /**
   * Removes the typed pages' history entries, highest first so the lower ones keep their place.
   * The entry in use cannot be removed; a page that reloads itself keeps it.
   * @param {import("electron").WebContents} guest @param {CardHeld} held
   */
  const forgetTypedEntries = (guest, held) => {
    const history = guest.navigationHistory;
    const active = history.getActiveIndex();
    for (const index of [...held.entries].sort((left, right) => right - left)) {
      if (index !== active) history.removeEntryAtIndex(index);
    }
    held.entries.clear();
  };

  /**
   * Keeps the pages a card was typed on out of the tab's history once it leaves them: their
   * entries carry the typed form values, which Back would restore into a page with no mark.
   * @param {import("electron").WebContents} guest @param {CardHeld} held
   */
  const watchHistory = (guest, held) => {
    if (held.watched.has(guest)) return;
    held.watched.add(guest);
    guest.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
      if (isMainFrame && held.onTypedPage)
        held.entries.add(guest.navigationHistory.getActiveIndex());
    });
    guest.on("did-navigate", () => {
      held.onTypedPage = false;
      forgetTypedEntries(guest, held);
    });
  };

  /**
   * @param {import("./browser-manager.cjs").BrowserTab} tab
   * @param {string} number @param {string} code
   */
  const holdCard = (tab, number, code) => {
    const guest = tab.guest;
    let held = cardTabs.get(tab);
    if (!held) {
      held = {
        numbers: new Set(),
        codes: new Set(),
        entries: new Set(),
        onTypedPage: false,
        watched: new WeakSet()
      };
      cardTabs.set(tab, held);
    }
    tab.cardTyped = true;
    held.numbers.add(number);
    held.codes.add(code);
    if (!guest || guest.isDestroyed()) return;
    watchHistory(guest, held);
    held.onTypedPage = true;
    held.entries.add(guest.navigationHistory.getActiveIndex());
  };

  /** @param {import("./browser-manager.cjs").BrowserTab} tab @returns {string[]} */
  const typedInto = (tab) => {
    const current = tab.guest ? marks.get(tab.guest) : undefined;
    return current?.held ? [...current.values] : [];
  };

  /** @param {unknown} sessionId @param {unknown} tabRef */
  const tabOfRef = (sessionId, tabRef) => {
    if (typeof sessionId !== "string" || typeof tabRef !== "string") return undefined;
    try {
      return requireTab(sessionId, tabRef);
    } catch {
      return undefined;
    }
  };

  /** @param {import("./browser-manager.cjs").BrowserTab | undefined} tab @returns {Typed} */
  const typedIn = (tab) =>
    tab === undefined
      ? { values: [], numbers: [] }
      : { values: typedInto(tab), numbers: [...(cardTabs.get(tab)?.numbers ?? [])] };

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
   * The checkout with a saved card, in one call: Arden types each named card field and then
   * clicks the shop's Pay button, all by refs from the snapshot taken before the first card
   * field. One call, because once a card field holds the card no page of the tab can be read
   * (`refuseReadWhileCardInForm`), so there is no snapshot between the fields and the Pay click.
   * Every field is checked (approval, place, frame, kind) before any is typed, so a refusal
   * leaves the form without the card. The values never leave this process.
   * @param {string} sessionId
   * @param {import("./browser-card-fill.cjs").CardCheckout} operation
   * @param {AbortSignal | undefined} signal
   */
  const checkout = async (sessionId, operation, signal) => {
    const { tab, origin } = checkedTab(sessionId, operation);
    const payments = cardPayments();
    const guest = tab.guest;
    const grant = payments && guest ? payments.grantFor(guest, origin, operation.card) : undefined;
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
    tab.revision += 1;
    const token = tokenFor(tab);
    /** @param {(typeof operation.fields)[number]} item @param {boolean} dryRun */
    const typeOne = (item, dryRun) =>
      typeCardField({
        adapter,
        tab,
        shop: origin,
        pageOrigin: () => tabOrigin(tab),
        grant,
        card: saved.card,
        field: item.field,
        nodeRef: item.nodeRef,
        signal,
        dryRun,
        beforeTyping: () => plantMark(guest, token),
        // From the first card field typed, the card-tab gate holds the tab for its whole life.
        onTyped: () => holdCard(tab, saved.card.number, saved.card.securityCode),
        confirm: () =>
          readMark(guest).then(
            (found) => found === token,
            () => false
          )
      });
    for (const item of operation.fields) await typeOne(item, true);
    for (const item of operation.fields) await typeOne(item, false);
    const clicked = await adapter
      .execute(tab.id, "click", [operation.payRef], { signal, timeoutMs: 10_000 })
      .then(
        (reply) => targetMiss(reply) === undefined,
        () => false
      );
    const title = cardTitle(saved.entry);
    const typed = operation.fields.map((item) => CARD_FIELD_WORDS[item.field]).join(", ");
    const current = manager.listTabs(sessionId).find((item) => item.tab_ref === tab.id);
    return {
      result: [
        `Typed the ${title}'s ${typed} into the card fields${clicked ? ` and clicked ${operation.payRef}` : `, but the click on ${operation.payRef} did not go through`}.`,
        "This tab's pages cannot be read while a form still holds the card. Wait for the page with browser_wait (load, or the address of the confirmation page), then take a snapshot to see the result. If reads stay refused, the shop kept the form: stop and tell the user what you know.",
        `Tab: ${tab.id}`
      ].join("\n\n"),
      preview: clicked ? "Card typed, Pay clicked" : "Card typed, Pay not clicked",
      data: { tab: current, card: title, clicked }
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
    /**
     * In a tab a card was typed into, a page read is given only when no form control anywhere in
     * the tab still holds the typed number or security code (checked in private worlds, in every
     * frame; unsure is "holds"). That yes or no cannot be used to test guesses, because in a card
     * tab the agent can put no text of its own into any form control: the card-tab gate refuses
     * every typing, filling and selecting but the card checkout itself. If an operation the gate
     * allows ever lets the agent place text in a control, this rule breaks.
     * @param {import("./browser-manager.cjs").BrowserTab} tab
     */
    refuseReadWhileCardInForm: async (tab) => {
      if (!tab.cardTyped && !cardTabs.has(tab)) return;
      const held = cardTabs.get(tab);
      const typed = { numbers: [...(held?.numbers ?? [])], codes: [...(held?.codes ?? [])] };
      if (held === undefined || (await cardStillInForm(tab, typed)))
        throw new BrowserToolHostError("browser_action_failed", CARD_IN_FORM);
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
      const tab = tabOfRef(sessionId, tabRef);
      const before = typedIn(tab);
      const secrets = () => {
        const after = typedIn(tab ?? tabOfRef(sessionId, tabRef));
        return {
          values: [...before.values, ...after.values],
          numbers: [...before.numbers, ...after.numbers]
        };
      };
      let output;
      try {
        output = await run();
      } catch (cause) {
        const values = secrets();
        if (values.values.length === 0 && values.numbers.length === 0) throw cause;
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
      if (values.values.length === 0 && values.numbers.length === 0) return output;
      return {
        ...output,
        result: scrub(output.result, values),
        preview: scrub(output.preview, values),
        ...(output.data === undefined ? {} : { data: redactRecord(output.data, values) })
      };
    },
    /**
     * Prepares a page read of a tab before it is cut to size, so a cut cannot leave part of a
     * typed value behind: typed values scrubbed, and in a tab a card was typed in, for the tab's
     * whole life, every text field's value left out, so the security code cannot be read back.
     * @param {import("./browser-manager.cjs").BrowserTab} tab
     * @param {unknown} page
     */
    scrubPage: (tab, page) => {
      const typed = typedIn(tab);
      const scrubbed =
        typed.values.length === 0 && typed.numbers.length === 0 ? page : redactValue(page, typed);
      return cardTabs.has(tab) || tab.cardTyped
        ? mapStrings(scrubbed, withoutFieldValues)
        : scrubbed;
    }
  });
}

module.exports = { createSiteSecretTools };
