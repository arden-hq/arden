const path = require("node:path");
const {
  CodexAuthError,
  PERMANENT_REFRESH,
  STATUS_MESSAGES,
  issueMessage
} = require("./codex-tokens.cjs");
const { createCodexTokenStore } = require("./codex-token-store.cjs");
const { createCodexTokenRequests } = require("./codex-token-requests.cjs");
const { HTTP_METHOD, HTTP_STATUS } = require("./http-values.cjs");
const {
  CALLBACK_PATH,
  authorizeUrl,
  listenOnCallbackPort,
  newPkceSession,
  respond
} = require("./codex-sign-in-page.cjs");

const LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;
const REFRESH_MARGIN_MS = 5 * 60 * 1_000;
const RESETTABLE_ISSUES = new Set(["saved_credentials", "sign_out"]);
const STATUS_STATE = Object.freeze({
  connected: "connected",
  disconnected: "disconnected",
  unavailable: "unavailable",
  signingIn: "signing_in"
});

/** @typedef {import("./codex-tokens.cjs").CodexTokens} CodexTokens */
/** @typedef {import("./codex-tokens.cjs").CodexStatus} CodexStatus */
/** @typedef {import("./codex-tokens.cjs").PendingSignIn} PendingSignIn */
/** @typedef {import("./codex-tokens.cjs").CodexAuthErrorCode} CodexAuthErrorCode */

/**
 * @param {{
 *   safeStorage?: import("./codex-tokens.cjs").CodexSafeStorage,
 *   userDataPath?: unknown,
 *   fetch?: (input: string, init: RequestInit) => Promise<Response>,
 *   openExternal?: (url: string) => Promise<unknown>,
 *   onStatusChange?: (status: CodexStatus) => void,
 *   onCredentialTiming?: (timing: { loadMs: number, refreshMs: number | null }) => void,
 * }} [options]
 */
function createCodexAuth(options) {
  const {
    safeStorage: givenSafeStorage,
    userDataPath,
    fetch: givenFetch,
    openExternal: givenOpenExternal,
    onStatusChange = () => {},
    onCredentialTiming = () => {}
  } = options ?? {};
  if (
    !givenSafeStorage ||
    typeof givenSafeStorage.encryptString !== "function" ||
    typeof givenSafeStorage.decryptString !== "function"
  ) {
    throw new TypeError("Electron safeStorage is required");
  }
  if (typeof userDataPath !== "string" || !path.isAbsolute(userDataPath)) {
    throw new TypeError("The Electron userData path must be absolute");
  }
  if (typeof givenFetch !== "function") throw new TypeError("A fetch implementation is required");
  if (typeof givenOpenExternal !== "function") throw new TypeError("openExternal is required");
  const openExternal = givenOpenExternal;
  const store = createCodexTokenStore({
    safeStorage: givenSafeStorage,
    encryptedPath: path.join(userDataPath, "auth", "openai-codex-auth.bin")
  });
  const requests = createCodexTokenRequests({ fetch: givenFetch });
  /** @type {Readonly<CodexTokens> | null | undefined} */
  let tokens;
  /** @type {Promise<Readonly<CodexTokens> | null> | null} */
  let loadPromise = null;
  /** @type {Promise<Readonly<CodexTokens>> | null} */
  let refreshPromise = null;
  /** @type {Promise<CodexStatus> | null} */
  let signInPromise = null;
  /** @type {PendingSignIn | null} */
  let pending = null;
  /** @type {CodexAuthErrorCode | null} */
  let issue = null;
  let authGeneration = 0;
  /** @type {AbortController | null} */
  let refreshAbort = null;

  /** @returns {CodexStatus} */
  function snapshot() {
    if (issue) {
      return Object.freeze({
        state: STATUS_STATE.unavailable,
        message: issueMessage(issue),
        ...(RESETTABLE_ISSUES.has(issue) ? { canReset: true } : {})
      });
    }
    if (pending) return Object.freeze({ state: STATUS_STATE.signingIn });
    return Object.freeze({ state: tokens ? STATUS_STATE.connected : STATUS_STATE.disconnected });
  }

  function notify() {
    try {
      onStatusChange(snapshot());
    } catch {}
  }

  async function loadTokens() {
    if (tokens !== undefined) return tokens;
    if (loadPromise) return loadPromise;
    const generation = authGeneration;
    loadPromise = (async () => {
      if (!store.encryptionAvailable()) throw new CodexAuthError("secure_storage");
      return store.read();
    })()
      .then(async (value) => {
        if (generation !== authGeneration) {
          if (value) await store.removeIfMatches(value).catch(() => {});
          return null;
        }
        tokens = value;
        issue = null;
        return value;
      })
      .catch((error) => {
        if (generation !== authGeneration) return null;
        tokens = null;
        issue = error instanceof CodexAuthError ? error.code : "saved_credentials";
        return null;
      })
      .finally(() => {
        loadPromise = null;
      });
    return loadPromise;
  }

  /** @param {Readonly<CodexTokens>} current @param {number} generation @param {AbortSignal} signal */
  async function refresh(current, generation, signal) {
    try {
      const next = await requests.refreshTokens(current, signal);
      if (generation !== authGeneration || signal.aborted) throw new CodexAuthError("cancelled");
      const verified = await store.write(next);
      if (generation !== authGeneration) {
        await store.removeIfMatches(verified).catch(() => {});
        throw new CodexAuthError("cancelled");
      }
      if (signal.aborted) throw new CodexAuthError("cancelled");
      tokens = verified;
      issue = null;
      notify();
      return verified;
    } catch (error) {
      if (error instanceof CodexAuthError && error.code === PERMANENT_REFRESH) {
        if (generation === authGeneration) {
          authGeneration += 1;
          tokens = null;
          issue = null;
          await store.remove();
          notify();
        }
      }
      throw error;
    }
  }

  /** @param {PendingSignIn} target @param {"connected" | "disconnected"} state @param {string | null} [message] */
  function finishLogin(target, state, message = null) {
    if (pending !== target) return;
    pending = null;
    clearTimeout(target.timeout);
    target.abort.abort();
    target.server.close();
    issue = null;
    /** @type {CodexStatus} */
    const result = Object.freeze(message ? { state, message } : { state });
    target.resolve(result);
    notify();
  }

  /** @param {PendingSignIn} target */
  function isSuperseded(target) {
    return (
      pending !== target || target.generation !== authGeneration || target.abort.signal.aborted
    );
  }

  /** @param {import("node:http").IncomingMessage} request @param {import("node:http").ServerResponse} response */
  async function handleCallback(request, response) {
    const target = pending;
    if (!target || request.method !== HTTP_METHOD.get) {
      response.writeHead(HTTP_STATUS.notFound).end();
      return;
    }
    let callback;
    try {
      callback = new URL(String(request.url), target.redirectUri);
    } catch {
      response.writeHead(HTTP_STATUS.notFound).end();
      return;
    }
    if (callback.pathname !== CALLBACK_PATH) {
      response.writeHead(HTTP_STATUS.notFound).end();
      return;
    }
    if (target.completing) {
      response.writeHead(HTTP_STATUS.conflict).end();
      return;
    }
    target.completing = true;
    const state = callback.searchParams.get("state");
    if (state !== target.state) {
      respond(response, false);
      finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.oauth_state);
      return;
    }
    const oauthError = callback.searchParams.get("error");
    if (oauthError) {
      respond(response, false);
      finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.oauth_denied);
      return;
    }
    const code = callback.searchParams.get("code");
    if (!code) {
      respond(response, false);
      finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.oauth_state);
      return;
    }
    try {
      const exchanged = await requests.exchangeCode(
        code,
        target.redirectUri,
        target.verifier,
        target.abort.signal
      );
      if (isSuperseded(target)) {
        respond(response, false);
        return;
      }
      const verified = await store.write(exchanged);
      if (isSuperseded(target)) {
        await store.removeIfMatches(verified).catch(() => {});
        respond(response, false);
        return;
      }
      tokens = verified;
      issue = null;
      respond(response, true);
      finishLogin(target, STATUS_STATE.connected);
    } catch {
      respond(response, false);
      finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.token_exchange);
    }
  }

  /** @returns {Promise<CodexStatus>} */
  async function beginSignIn() {
    await loadTokens();
    if (issue) return snapshot();
    if (tokens) return snapshot();
    const { verifier, challenge, state } = newPkceSession();
    const listening = await listenOnCallbackPort((request, response) => {
      void handleCallback(request, response);
    });
    if (listening === null) {
      return Object.freeze({
        state: STATUS_STATE.disconnected,
        message: STATUS_MESSAGES.callback_server
      });
    }
    const { server, redirectUri } = listening;
    const authorize = authorizeUrl({ redirectUri, challenge, state });
    /** @type {Promise<CodexStatus>} */
    const result = new Promise((resolve) => {
      /** @type {PendingSignIn} */
      const target = {
        server,
        state,
        verifier,
        redirectUri,
        generation: authGeneration,
        abort: new AbortController(),
        completing: false,
        resolve,
        timeout: setTimeout(() => {
          finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.timeout);
        }, LOGIN_TIMEOUT_MS)
      };
      pending = target;
    });
    notify();
    try {
      await openExternal(authorize.href);
    } catch {
      const target = pending;
      if (target) finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.browser);
    }
    return result;
  }

  function signIn() {
    if (signInPromise) return signInPromise;
    const run = beginSignIn().finally(() => {
      if (signInPromise === run) signInPromise = null;
    });
    signInPromise = run;
    return run;
  }

  async function status() {
    await loadTokens();
    return snapshot();
  }

  /** @param {Promise<unknown>} promise @param {AbortSignal | undefined} signal @returns {Promise<boolean>} */
  function waitForRefresh(promise, signal) {
    if (!signal) return promise.then(() => true);
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      let settled = false;
      /** @param {boolean} value @param {unknown} [error] */
      const finish = (value, error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(value);
      };
      const onAbort = () => finish(false);
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        () => finish(true),
        (error) => finish(false, error)
      );
    });
  }

  /** @param {{ forceRefresh?: boolean, signal?: AbortSignal }} [request] */
  async function getCredential({ forceRefresh = false, signal } = {}) {
    if (signal?.aborted) return null;
    const startedAt = performance.now();
    const current = await loadTokens();
    const loadMs = Math.round(performance.now() - startedAt);
    /** @type {number | null} */
    let refreshMs = null;
    const report = () => {
      try {
        onCredentialTiming({ loadMs, refreshMs });
      } catch {}
    };
    if (!current || issue || signal?.aborted) {
      report();
      return null;
    }
    if (forceRefresh || current.expires <= Date.now() + REFRESH_MARGIN_MS) {
      const refreshStartedAt = performance.now();
      if (!refreshPromise) {
        const generation = authGeneration;
        refreshAbort = new AbortController();
        refreshPromise = refresh(current, generation, refreshAbort.signal).finally(() => {
          refreshPromise = null;
          refreshAbort = null;
        });
      }
      const refreshed = await waitForRefresh(refreshPromise, signal);
      refreshMs = Math.round(performance.now() - refreshStartedAt);
      report();
      if (!refreshed) return null;
    } else {
      report();
    }
    if (!tokens || issue || signal?.aborted) return null;
    return Object.freeze({
      accessToken: tokens.access,
      ...(tokens.accountId ? { accountId: tokens.accountId } : {})
    });
  }

  async function signOut() {
    authGeneration += 1;
    refreshAbort?.abort();
    const target = pending;
    if (target) finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.cancelled);
    tokens = null;
    issue = null;
    try {
      await store.remove();
    } catch {
      tokens = null;
      issue = "sign_out";
    }
    notify();
    return snapshot();
  }

  function dispose() {
    refreshAbort?.abort();
    const target = pending;
    if (target) finishLogin(target, STATUS_STATE.disconnected, STATUS_MESSAGES.cancelled);
  }

  return Object.freeze({ status, signIn, signOut, getCredential, dispose });
}

module.exports = {
  STATUS_STATE,
  createCodexAuth
};
