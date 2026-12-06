const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { originMatches } = require("./site-secrets.cjs");
const {
  FIELD_KIND,
  checkFocus,
  topFrameId,
  typedIntoChecked
} = require("./browser-field-check.cjs");

/**
 * @typedef {{ executeJavaScriptInIsolatedWorld(worldId: number, scripts: import("electron").WebSource[]): Promise<unknown> }} MarkedPage
 * @typedef {import("./browser-card-fill.cjs").CardPage & MarkedPage} SecretTypingPage
 * @typedef {Pick<import("./browser-card-fill.cjs").CardTab, "id" | "ownership"> & { revision: number, guest: SecretTypingPage | null }} SecretTypingTab
 */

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

const MARK_WORLD = 7_313;

const MARK_KEY = "__ardenSecretMark";

/**
 * @param {MarkedPage} contents
 * @param {string} token
 */
async function plantMark(contents, token) {
  await contents.executeJavaScriptInIsolatedWorld(MARK_WORLD, [
    { code: `globalThis.${MARK_KEY} = ${JSON.stringify(token)};` }
  ]);
}

/**
 * @param {MarkedPage} contents
 * @returns {Promise<unknown>}
 */
function readMark(contents) {
  return contents.executeJavaScriptInIsolatedWorld(MARK_WORLD, [
    { code: `globalThis.${MARK_KEY}` }
  ]);
}

/**
 * @param {{
 *   adapter: import("./browser-card-fill.cjs").CardAdapter,
 *   tab: SecretTypingTab,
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
  const startRevision = tab.revision;
  const topFrame = await topFrameId(debuggerApi);
  const focus =
    topFrame === undefined
      ? { facts: null, element: undefined }
      : await checkFocus(debuggerApi, topFrame, undefined);
  const focused = focus.facts;
  if (!originMatches(origin, pageOrigin()) || !originMatches(origin, focused?.origin)) {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.origin);
  }
  if (focused?.field !== FIELD_KIND.input || focused.password !== true) {
    throw new BrowserToolHostError(
      "browser_action_failed",
      focused?.field === FIELD_KIND.frame ? SECRET_REFUSALS.frame : SECRET_REFUSALS.field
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
  if (contents.isDestroyed()) {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.unavailable);
  }
  if (!originMatches(origin, pageOrigin())) {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.origin);
  }
  if (tab.ownership !== "agent" || tab.revision !== startRevision) {
    throw new BrowserToolHostError("browser_action_failed", SECRET_REFUSALS.user);
  }
  if (signal?.aborted) {
    throw new BrowserToolHostError("browser_cancelled", "Browser request was cancelled", {
      retryable: true
    });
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

module.exports = { plantMark, readMark, typeSiteSecret };
