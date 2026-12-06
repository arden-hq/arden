const { randomUUID } = require("node:crypto");
const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const {
  FIELD_KIND,
  checkFocus,
  nodeOf,
  topFrameId,
  typedIntoChecked
} = require("./browser-field-check.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { originMatches, redactSecrets } = require("./site-secrets.cjs");
const { fieldOf, isRecord } = require("./unknown.cjs");
const {
  afterHandover,
  clickPay,
  watchLeaving,
  findCardFields,
  findPayButton,
  focusedCardFrameIs,
  typeCardField
} = require("./browser-card-fill.cjs");
const { handOverTab, steeredByAnotherSite } = require("./browser-card-gate.cjs");
const { cardTitle } = require("./vendor/std.cjs");
const { plantMark, readMark, typeSiteSecret } = require("./browser-secret-typing.cjs");
const { redactRecord, redactValue } = require("./browser-secret-redact.cjs");
const { OPERATION_TYPE } = require("./browser-tool-operation.cjs");
const { ACTION } = require("./browser-tool-act-request.cjs");

/**
 * @typedef {import("./browser-secret-typing.cjs").SecretTypingPage & import("./leaving-page.cjs").LeavingPage & import("./vault-card-pay.cjs").PaymentPage} SecretPage
 * @typedef {import("./browser-card-fill.cjs").CardTab & Pick<import("./browser-tab.cjs").BrowserTab, "profileId" | "revision" | "openerTabId" | "cardShop"> & { guest: (SecretPage & Pick<import("electron").WebContents, "getURL">) | null }} SecretTab
 * @typedef {import("./browser-card-gate.cjs").SteeringManager & { selectTab(tabRef: string): void }} SecretManager
 * @typedef {Pick<import("./browser-tool-host.cjs").BrowserToolAdapter, "execute" | "endSession" | "isAttached">} SecretAdapter
 */

const TYPING_REFUSED =
  "Arden did not type this text, so nothing was changed. Take a fresh interactive snapshot, or ask the user to type it with Take control.";

const TYPING_AFTER_SECRET_REFUSED =
  "Arden already typed a saved secret on this page, so it will not type more text until the page navigates. Taking a fresh snapshot will not clear this lock: submit the form if ready, reload the page to fill non-secret fields (such as email or username) before the saved secret, or ask the user to finish with Take control.";

const SCREENSHOT_REFUSED =
  "Arden typed a saved secret on this page, so it takes no screenshot of it until the page loads again. Use browser_snapshot instead.";

const USERNAME_WORLD_NAME = "arden-username-check";

const USERNAME_FIELD_CHECK = `(() => {
  const AUTOCOMPLETE = new Set(["current-password", "new-password", "one-time-code"]);
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  const origin = location.origin;
  if (!element || !element.isConnected || element === document.body || element === document.documentElement) {
    return { origin, field: "none" };
  }
  if (element.tagName === "IFRAME") return { origin, field: "frame" };
  if (element.tagName !== "INPUT" || element.disabled || element.readOnly) {
    return { origin, field: "other" };
  }
  const type = String(element.type || "").toLowerCase();
  if (type === "password") return { origin, field: "input", password: true };
  if (!["text", "email", "tel", "search", "url", ""].includes(type)) {
    return { origin, field: "other" };
  }
  const tokens = String(element.getAttribute("autocomplete") || "").toLowerCase().split(/\\s+/).filter(Boolean);
  if (tokens.some((token) => AUTOCOMPLETE.has(token) || token.startsWith("cc-"))) {
    return { origin, field: "input", password: true };
  }
  try { element.select(); } catch {}
  return { origin, field: "input", password: false };
})()`;

const USERNAME_FOCUSED = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  return element;
})()`;

/**
 * @param {import("./browser-field-check.cjs").Debugger} debuggerApi
 * @param {string} frameId
 * @returns {Promise<{ facts: { origin?: unknown, field?: unknown, password?: unknown } | null, element: string | undefined }>}
 */
async function inspectUsernameFocus(debuggerApi, frameId) {
  try {
    const world = await debuggerApi.sendCommand("Page.createIsolatedWorld", {
      frameId,
      worldName: USERNAME_WORLD_NAME
    });
    const contextId = fieldOf(world, "executionContextId");
    const read = await debuggerApi.sendCommand("Runtime.evaluate", {
      expression: USERNAME_FIELD_CHECK,
      contextId,
      returnByValue: true
    });
    const value = fieldOf(fieldOf(read, "result"), "value");
    const facts = isRecord(value) ? value : null;
    const handle = await debuggerApi.sendCommand("Runtime.evaluate", {
      expression: USERNAME_FOCUSED,
      contextId,
      returnByValue: false
    });
    const objectId = fieldOf(fieldOf(handle, "result"), "objectId");
    return { facts, element: typeof objectId === "string" ? objectId : undefined };
  } catch {
    return { facts: null, element: undefined };
  }
}

/** @param {AbortSignal | undefined} signal */
function throwIfCancelled(signal) {
  if (signal?.aborted) {
    throw new BrowserToolHostError("browser_cancelled", "Browser request was cancelled", {
      retryable: true
    });
  }
}

/**
 * @param {{
 *   manager: SecretManager,
 *   adapter: SecretAdapter,
 *   siteSecrets: () => import("./browser-tool-host.cjs").BrowserSiteSecrets | null,
 *   requireTab: (sessionId: string, tabRef: string) => SecretTab,
 *   tabOrigin: typeof import("./browser-tool-session.cjs").tabOrigin,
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
  /** @type {WeakMap<SecretPage, Mark>} */
  const marks = new WeakMap();
  /** @type {Set<string>} */
  const stopped = new Set();

  /** @param {SecretPage} guest @param {Mark} current */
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

  /** @param {SecretTab} tab @returns {string} */
  const tokenFor = (tab) => {
    const existing = tab.guest ? marks.get(tab.guest) : undefined;
    return existing?.token ?? randomUUID();
  };

  /** @param {SecretTab} tab @param {string} value @param {string} token */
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

  /** @param {SecretTab} tab @returns {string[]} */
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
    const pay = await findPayButton({
      adapter,
      tab,
      shop: origin,
      grant,
      payRef: operation.payRef,
      signal
    });
    handOverTab(tab, origin);
    const token = tokenFor(tab);
    let started = false;
    const typeAndPay = async (/** @type {() => boolean} */ left) => {
      for (const kept of fields) {
        if (approval() !== grant) throw new Error("The payment's approval ended");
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
          left,
          onKeystroke: () => {
            started = true;
          }
        });
      }
      await clickPay(tab, pay, left);
    };
    const leaving = watchLeaving(guest);
    try {
      await adapter.endSession(tab.id);
      await typeAndPay(leaving.left);
    } catch {
      throw afterHandover(started);
    } finally {
      leaving.stop();
    }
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
   * @param {{
   *   tab: SecretTab,
   *   origin: string,
   *   userName: string,
   *   nodeRef: string,
   *   signal: AbortSignal | undefined,
   *   onMutated: () => void,
   * }} input
   */
  const fillUsername = async ({ tab, origin, userName, nodeRef, signal, onMutated }) => {
    throwIfCancelled(signal);
    let focused;
    try {
      focused = await adapter.execute(tab.id, "focus", [nodeRef], { signal, timeoutMs: 10_000 });
    } catch (cause) {
      throwIfCancelled(signal);
      throw new BrowserToolHostError(
        "browser_action_failed",
        `Nothing was typed: ${safeDetail(cause, "no element matched the username target").slice(0, 600)} Take a fresh interactive snapshot.`
      );
    }
    throwIfCancelled(signal);
    const miss = targetMiss(focused);
    if (miss !== undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        `Nothing was typed: ${safeDetail(miss, "no element matched the username target").slice(0, 600)} Take a fresh interactive snapshot.`
      );
    }
    const focusData = fieldOf(focused, "data");
    if (fieldOf(focusData, "topFrame") === false) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "The username field is inside an embedded frame, so Arden did not type the credentials. The user can sign in with Take control."
      );
    }
    const expectedNode = fieldOf(focusData, "backendNodeId");
    const contents = tab.guest;
    const debuggerApi = contents && !contents.isDestroyed() ? contents.debugger : null;
    if (!contents || !debuggerApi?.isAttached()) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "Arden's browser connection is not ready, so nothing was typed. Take a fresh snapshot and retry."
      );
    }
    if (tab.ownership !== "agent") {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "The user took control of this tab, so nothing was typed."
      );
    }
    const startRevision = tab.revision;
    const topFrame = await topFrameId(debuggerApi);
    const focus =
      topFrame === undefined
        ? { facts: null, element: undefined }
        : await inspectUsernameFocus(debuggerApi, topFrame);
    const releaseHandle = () => {
      if (focus.element === undefined) return;
      void debuggerApi
        .sendCommand("Runtime.releaseObject", { objectId: focus.element })
        .catch(() => {});
    };
    try {
      const facts = focus.facts;
      if (!originMatches(origin, tabOrigin(tab)) || !originMatches(origin, facts?.origin)) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "The page is no longer on the site this secret was saved for, so nothing was typed. Take a fresh snapshot."
        );
      }
      if (facts?.field !== FIELD_KIND.input || facts.password === true) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          facts?.field === FIELD_KIND.frame
            ? "The username field is inside an embedded frame, so Arden did not type the credentials. The user can sign in with Take control."
            : "Arden types a saved username only into a non-password input field, so nothing was typed. Target the username or email field from a fresh snapshot."
        );
      }
      if (focus.element === undefined) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "Arden could not verify the focused username field, so nothing was typed. Take a fresh interactive snapshot."
        );
      }
      if (typeof expectedNode === "number") {
        const actualNode = await nodeOf(debuggerApi, undefined, focus.element);
        if (actualNode !== expectedNode) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            "Focus did not stay on the approved username field, so nothing was typed. Take a fresh interactive snapshot."
          );
        }
      }
      throwIfCancelled(signal);
      if (contents.isDestroyed()) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "Arden's browser connection is not ready, so nothing was typed. Take a fresh snapshot and retry."
        );
      }
      if (!originMatches(origin, tabOrigin(tab))) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "The page is no longer on the site this secret was saved for, so nothing was typed. Take a fresh snapshot."
        );
      }
      if (tab.ownership !== "agent" || tab.revision !== startRevision) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "The user took control of this tab, so nothing was typed."
        );
      }
      onMutated();
      let setStatus = "error";
      try {
        const setReply = await debuggerApi.sendCommand("Runtime.callFunctionOn", {
          objectId: focus.element,
          functionDeclaration: `function (val) {
            if (!this.isConnected) return "detached";
            if (this.localName !== "input" || this.type === "password") return "invalid";
            const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), "value");
            if (desc && typeof desc.set === "function") desc.set.call(this, val);
            else this.value = val;
            this.dispatchEvent(new Event("input", { bubbles: true }));
            this.dispatchEvent(new Event("change", { bubbles: true }));
            return this.value === val ? "ok" : "mismatch";
          }`,
          arguments: [{ value: userName }],
          returnByValue: true
        });
        if (fieldOf(setReply, "exceptionDetails") === undefined) {
          const val = fieldOf(fieldOf(setReply, "result"), "value");
          if (typeof val === "string") setStatus = val;
        }
      } catch {}
      const landed =
        setStatus === "ok" &&
        originMatches(origin, tabOrigin(tab)) &&
        (await typedIntoChecked(debuggerApi, undefined, focus.element, userName));
      if (!landed) {
        throw new BrowserToolHostError(
          "browser_action_outcome_unknown",
          "Arden already typed into the username field, so the page changed, but could not confirm the username landed in the approved field. Take a fresh interactive snapshot; do not repeat it blindly.",
          { outcomeUnknown: true }
        );
      }
    } finally {
      releaseHandle();
    }
  };

  /**
   * @param {string} sessionId
   * @param {{ tabRef: string, profileRef: string, origin: string, expectedRevision: number, secret: string, target: { nodeRef: string }, usernameTarget?: { nodeRef: string, exact: boolean } }} operation
   * @param {AbortSignal | undefined} signal
   */
  const fill = async (sessionId, operation, signal) => {
    throwIfCancelled(signal);
    const { tab, origin } = checkedTab(sessionId, operation);
    const store = siteSecrets();
    /** @type {{ value: string, userName?: string } | undefined} */
    const entry = store
      ? await (
          typeof store.resolveEntry === "function"
            ? store.resolveEntry({ pageOrigin: origin, name: operation.secret })
            : store
                .resolve({ pageOrigin: origin, name: operation.secret })
                .then((value) => (value === undefined ? undefined : { value }))
        ).catch(() => undefined)
      : undefined;
    throwIfCancelled(signal);
    if (entry === undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        `No secret named ${operation.secret} is saved for ${origin}, so nothing was typed. Ask the user for it with browser_ask_secret.`
      );
    }
    if (operation.usernameTarget !== undefined && entry.userName === undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        `No username is saved for secret ${operation.secret} on ${origin}, so nothing was typed.`
      );
    }
    if (operation.usernameTarget !== undefined && typeof adapter.isAttached === "function") {
      /** @param {string} ref @param {string} label */
      const requireAttached = async (ref, label) => {
        throwIfCancelled(signal);
        const attached = await adapter.isAttached?.(tab.id, ref, { signal }).catch(() => false);
        throwIfCancelled(signal);
        if (!attached) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            `Nothing was typed: the ${label} field is no longer attached to the page. Take a fresh interactive snapshot.`
          );
        }
      };
      await requireAttached(operation.usernameTarget.nodeRef, "username");
      await requireAttached(operation.target.nodeRef, "password");
    }
    if (operation.usernameTarget !== undefined) {
      throwIfCancelled(signal);
      const pwFocus = await adapter
        .execute(tab.id, ACTION.focus, [operation.target.nodeRef], { signal, timeoutMs: 10_000 })
        .catch(() => undefined);
      throwIfCancelled(signal);
      const pwMiss = targetMiss(pwFocus);
      if (pwFocus === undefined || pwMiss !== undefined) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          `Nothing was typed: ${safeDetail(pwMiss, "the password field could not be focused").slice(0, 600)} Take a fresh interactive snapshot.`
        );
      }
      const pwFocusData = fieldOf(pwFocus, "data");
      if (fieldOf(pwFocusData, "topFrame") === false) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "The password field is inside an embedded frame, so Arden did not type the credentials. The user can sign in with Take control."
        );
      }
      const expectedPwNode = fieldOf(pwFocusData, "backendNodeId");
      const pwContents = tab.guest;
      const pwDebugger = pwContents && !pwContents.isDestroyed() ? pwContents.debugger : null;
      if (!pwContents || !pwDebugger?.isAttached()) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "Arden's browser connection is not ready, so nothing was typed. Take a fresh snapshot and retry."
        );
      }
      const pwTopFrame = await topFrameId(pwDebugger);
      const pwCheck =
        pwTopFrame === undefined
          ? { facts: null, element: undefined }
          : await checkFocus(pwDebugger, pwTopFrame, undefined);
      try {
        if (
          !originMatches(origin, tabOrigin(tab)) ||
          !originMatches(origin, pwCheck.facts?.origin)
        ) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            "The page is no longer on the site this secret was saved for, so nothing was typed. Take a fresh snapshot."
          );
        }
        if (pwCheck.facts?.field !== FIELD_KIND.input || pwCheck.facts.password !== true) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            pwCheck.facts?.field === FIELD_KIND.frame
              ? "The password field is inside an embedded frame, so Arden did not type the credentials. The user can sign in with Take control."
              : "Arden types a saved secret only into a password field, so nothing was typed. Target the password field from a fresh snapshot."
          );
        }
        if (typeof expectedPwNode === "number") {
          const actualPwNode =
            pwCheck.element === undefined
              ? undefined
              : await nodeOf(pwDebugger, undefined, pwCheck.element);
          if (actualPwNode !== expectedPwNode) {
            throw new BrowserToolHostError(
              "browser_action_failed",
              "Focus did not stay on the approved password field, so nothing was typed. Take a fresh interactive snapshot."
            );
          }
        }
      } finally {
        if (pwCheck.element !== undefined) {
          void pwDebugger
            .sendCommand("Runtime.releaseObject", { objectId: pwCheck.element })
            .catch(() => {});
        }
      }
    }
    throwIfCancelled(signal);
    checkedTab(sessionId, operation);
    tab.revision += 1;
    let usernameTyped = false;
    if (operation.usernameTarget !== undefined && entry.userName !== undefined) {
      await fillUsername({
        tab,
        origin,
        userName: entry.userName,
        nodeRef: operation.usernameTarget.nodeRef,
        signal,
        onMutated: () => {
          usernameTyped = true;
        }
      });
    }
    const token = tokenFor(tab);
    try {
      await typeSiteSecret({
        adapter,
        tab,
        origin,
        pageOrigin: () => tabOrigin(tab),
        value: entry.value,
        nodeRef: operation.target.nodeRef,
        signal,
        token,
        onTyped: () => mark(tab, entry.value, token)
      });
    } catch (cause) {
      if (usernameTyped) {
        throw new BrowserToolHostError(
          "browser_action_outcome_unknown",
          "Arden already typed the saved username into the page, so the page changed, but could not finish typing the saved secret into the password field. Take a fresh interactive snapshot; do not repeat it blindly.",
          { outcomeUnknown: true }
        );
      }
      throw cause;
    }
    const current = manager.listTabs(sessionId).find((item) => item.tab_ref === tab.id);
    const filledUsername = operation.usernameTarget !== undefined && entry.userName !== undefined;
    return {
      result: filledUsername
        ? `Typed the saved username and secret ${operation.secret} into the login fields. Nothing was submitted.\n\nTab: ${tab.id}`
        : `Typed the saved secret ${operation.secret} into the password field. Nothing was submitted.\n\nTab: ${tab.id}`,
      preview: "Browser fill",
      data: {
        tab: current,
        secret: operation.secret,
        ...(filledUsername ? { filled_username: true } : {})
      }
    };
  };

  /** @param {string} sessionId @param {{ tabRef: string, shop: string, frame: string }} operation */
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
     * @param {import("./browser-tool-operation.cjs").BrowserOperation} operation
     * @param {AbortSignal | undefined} signal
     */
    execute: (sessionId, operation, signal) => {
      if (operation.type === OPERATION_TYPE.siteSecrets) return names(operation.origin);
      if (operation.type === OPERATION_TYPE.act && operation.secret !== undefined) {
        return fill(sessionId, operation, signal);
      }
      if (operation.type === OPERATION_TYPE.cardCheckout)
        return checkout(sessionId, operation, signal);
      if (operation.type === OPERATION_TYPE.cardFrame) return cardFrame(sessionId, operation);
      return undefined;
    },
    /** @param {SecretTab} tab */
    refuseScreenshot: (tab) => {
      if (typedInto(tab).length > 0) {
        throw new BrowserToolHostError("browser_action_failed", SCREENSHOT_REFUSED);
      }
    },
    /**
     * @param {string} sessionId
     * @param {SecretTab} tab
     * @param {{ action: string, value?: string, values?: string[] }} operation
     */
    refuseTypedSecret: async (sessionId, tab, operation) => {
      const typed = [...(operation.values ?? [])];
      if (operation.value !== undefined && operation.action !== ACTION.scroll)
        typed.push(operation.value);
      if (typed.length === 0) return;
      if (stopped.has(sessionId)) {
        throw new BrowserToolHostError("browser_action_failed", TYPING_REFUSED);
      }
      if (operation.action !== ACTION.press && typedInto(tab).length > 0) {
        throw new BrowserToolHostError("browser_action_failed", TYPING_AFTER_SECRET_REFUSED);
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
        cause.message = redactSecrets(cause.message, values);
        throw cause;
      }
      const values = secrets();
      if (values.length === 0) return output;
      return {
        ...output,
        result: redactSecrets(output.result, values),
        preview: redactSecrets(output.preview, values),
        ...(output.data === undefined ? {} : { data: redactRecord(output.data, values) })
      };
    },
    /**
     * @param {SecretTab} tab
     * @param {unknown} page
     */
    scrubPage: (tab, page) => {
      const values = typedInto(tab);
      return values.length === 0 ? page : redactValue(page, values);
    }
  });
}

module.exports = { createSiteSecretTools };
