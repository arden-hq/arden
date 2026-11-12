const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { writeAtomic } = require("./vendor/std.cjs");
const { errorCode, fieldOf, isRecord } = require("./unknown.cjs");

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const DEFAULT_ISSUER = "https://auth.openai.com";
const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = "/auth/callback";
const LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;
const TOKEN_TIMEOUT_MS = 30_000;
const REFRESH_MARGIN_MS = 5 * 60 * 1_000;
const PERMANENT_REFRESH_CODES = new Set([
  "invalid_grant",
  "refresh_token_expired",
  "refresh_token_reused",
  "refresh_token_invalidated"
]);

const STATUS_MESSAGES = Object.freeze({
  secure_storage: "Secure credential storage is unavailable on this device.",
  saved_credentials: "Saved Codex credentials could not be opened.",
  callback_server: "Codex sign-in could not start. Check whether another app is using port 1455.",
  browser: "The sign-in page could not be opened.",
  oauth_state: "Sign-in verification failed. Try again.",
  oauth_denied: "OpenAI sign-in was cancelled.",
  token_exchange: "OpenAI sign-in did not complete. Try again.",
  timeout: "Sign-in expired. Try again.",
  cancelled: "Sign-in was cancelled.",
  sign_out: "Codex credentials could not be removed."
});

/** @typedef {keyof typeof STATUS_MESSAGES} StatusIssue */
/** @typedef {StatusIssue | "permanent_refresh"} CodexAuthErrorCode */
/** @typedef {{ access: string, refresh: string, expires: number, accountId: string | null }} CodexTokens */
/**
 * @typedef {Readonly<
 *   | { state: "unavailable", message: string | undefined, canReset?: true }
 *   | { state: "signing_in" }
 *   | { state: "connected" | "disconnected", message?: string }
 * >} CodexStatus
 */
/**
 * @typedef {{
 *   server: import("node:http").Server,
 *   state: string,
 *   verifier: string,
 *   redirectUri: string,
 *   generation: number,
 *   abort: AbortController,
 *   completing: boolean,
 *   resolve: (status: CodexStatus) => void,
 *   timeout: ReturnType<typeof setTimeout>,
 * }} PendingSignIn
 */
/**
 * @typedef {{
 *   encryptString(plainText: string): Buffer,
 *   decryptString(encrypted: Buffer): string,
 *   isEncryptionAvailable?: () => boolean,
 *   getSelectedStorageBackend?: () => string,
 * }} CodexSafeStorage
 */

/** @param {CodexAuthErrorCode} code @returns {string | undefined} */
function issueMessage(code) {
  return code === "permanent_refresh" ? undefined : STATUS_MESSAGES[code];
}

class CodexAuthError extends Error {
  /** @param {CodexAuthErrorCode} code */
  constructor(code) {
    super(issueMessage(code) ?? STATUS_MESSAGES.token_exchange);
    this.name = "CodexAuthError";
    this.code = code;
  }
}

/** @param {Buffer} value */
function base64Url(value) {
  return Buffer.from(value).toString("base64url");
}

/** @param {unknown} token @returns {Record<string, unknown> | null} */
function decodeJwtClaims(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    /** @type {unknown} */
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return isRecord(claims) && !Array.isArray(claims) ? claims : null;
  } catch {
    return null;
  }
}

/** @param {Record<string, unknown> | null} claims @returns {string | null} */
function accountIdFromClaims(claims) {
  if (!claims) return null;
  const direct = claims.chatgpt_account_id;
  if (typeof direct === "string" && direct.length > 0) return direct;
  const auth = claims["https://api.openai.com/auth"];
  if (isRecord(auth)) {
    const nested = auth.chatgpt_account_id;
    if (typeof nested === "string" && nested.length > 0) return nested;
  }
  /** @type {unknown} */
  const firstOrg = Array.isArray(claims.organizations) ? claims.organizations[0] : null;
  const orgId = fieldOf(firstOrg, "id");
  return typeof orgId === "string" && orgId.length > 0 ? orgId : null;
}

/** @param {unknown} value */
function accountIdFromResponse(value) {
  return (
    accountIdFromClaims(decodeJwtClaims(fieldOf(value, "id_token"))) ??
    accountIdFromClaims(decodeJwtClaims(fieldOf(value, "access_token")))
  );
}

/** @param {unknown} value @returns {Readonly<CodexTokens> | null} */
function parseStoredTokens(value) {
  if (!isRecord(value) || Array.isArray(value)) return null;
  if (typeof value.access !== "string" || value.access.length === 0) return null;
  if (typeof value.refresh !== "string" || value.refresh.length === 0) return null;
  if (typeof value.expires !== "number" || !Number.isFinite(value.expires) || value.expires <= 0)
    return null;
  const accountId =
    typeof value.accountId === "string" && value.accountId.length > 0 ? value.accountId : null;
  return Object.freeze({
    access: value.access,
    refresh: value.refresh,
    expires: Math.trunc(value.expires),
    accountId
  });
}

/**
 * @param {unknown} value
 * @param {string | null} [fallbackRefresh]
 * @param {string | null} [fallbackAccountId]
 * @returns {Readonly<CodexTokens>}
 */
function tokensFromResponse(value, fallbackRefresh = null, fallbackAccountId = null) {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new CodexAuthError("token_exchange");
  }
  const access = value.access_token;
  const refresh = value.refresh_token ?? fallbackRefresh;
  if (typeof access !== "string" || access.length === 0) {
    throw new CodexAuthError("token_exchange");
  }
  if (typeof refresh !== "string" || refresh.length === 0) {
    throw new CodexAuthError("token_exchange");
  }
  const expiresIn =
    typeof value.expires_in === "number" &&
    Number.isFinite(value.expires_in) &&
    value.expires_in > 0
      ? value.expires_in
      : 3_600;
  return Object.freeze({
    access,
    refresh,
    expires: Date.now() + Math.trunc(expiresIn * 1_000),
    accountId: accountIdFromResponse(value) ?? fallbackAccountId
  });
}

/** @param {CodexTokens} tokens */
function storedJson(tokens) {
  return JSON.stringify({
    type: "oauth",
    access: tokens.access,
    refresh: tokens.refresh,
    expires: tokens.expires,
    ...(tokens.accountId ? { accountId: tokens.accountId } : {})
  });
}

/** @param {CodexTokens | null | undefined} left @param {CodexTokens | null | undefined} right */
function sameTokens(left, right) {
  return (
    left?.access === right?.access &&
    left?.refresh === right?.refresh &&
    left?.expires === right?.expires &&
    left?.accountId === right?.accountId
  );
}

/** @param {unknown} value @param {number} [depth] @returns {boolean} */
function hasPermanentRefreshCode(value, depth = 0) {
  if (typeof value === "string") return PERMANENT_REFRESH_CODES.has(value);
  if (!isRecord(value) || depth >= 4) return false;
  return (
    hasPermanentRefreshCode(value.error, depth + 1) ||
    hasPermanentRefreshCode(value.code, depth + 1)
  );
}

/** @param {boolean} ok */
function successPage(ok) {
  const title = ok ? "Authorization successful" : "Authorization failed";
  const detail = ok
    ? "You can close this window and return to Arden."
    : "Return to Arden and try again.";
  return `<!doctype html><html><head><meta charset="utf-8"><title>Arden — Codex</title></head><body style="font-family:system-ui;padding:48px;background:#131010;color:#f1ecec"><h1>${title}</h1><p>${detail}</p><script>setTimeout(()=>window.close(),2000)</script></body></html>`;
}

/**
 * @param {{
 *   safeStorage?: CodexSafeStorage,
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

  const safeStorage = givenSafeStorage;
  const fetchImpl = givenFetch;
  const openExternal = givenOpenExternal;

  const encryptedPath = path.join(userDataPath, "auth", "openai-codex-auth.bin");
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
  /** @type {Promise<unknown>} */
  let storageTail = Promise.resolve();

  /**
   * @template T
   * @param {() => Promise<T>} operation
   * @returns {Promise<T>}
   */
  function mutateStorage(operation) {
    const run = storageTail.then(operation, operation);
    storageTail = run.catch(() => {});
    return run;
  }

  function encryptionAvailable() {
    try {
      if (
        typeof safeStorage.isEncryptionAvailable !== "function" ||
        !safeStorage.isEncryptionAvailable()
      ) {
        return false;
      }
      if (
        process.platform === "linux" &&
        typeof safeStorage.getSelectedStorageBackend === "function" &&
        safeStorage.getSelectedStorageBackend() === "basic_text"
      )
        return false;
      return true;
    } catch {
      return false;
    }
  }

  /** @returns {CodexStatus} */
  function snapshot() {
    if (issue) {
      return Object.freeze({
        state: "unavailable",
        message: issueMessage(issue),
        ...(["saved_credentials", "sign_out"].includes(issue) ? { canReset: true } : {})
      });
    }
    if (pending) return Object.freeze({ state: "signing_in" });
    return Object.freeze({ state: tokens ? "connected" : "disconnected" });
  }

  function notify() {
    try {
      onStatusChange(snapshot());
    } catch {}
  }

  /** @returns {Promise<Readonly<CodexTokens> | null>} */
  async function readEncrypted() {
    let encrypted;
    try {
      encrypted = await fs.readFile(encryptedPath);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw new CodexAuthError("saved_credentials");
    }
    try {
      return parseStoredTokens(JSON.parse(safeStorage.decryptString(encrypted)));
    } catch {
      throw new CodexAuthError("saved_credentials");
    }
  }

  /** @param {CodexTokens} nextTokens */
  async function writeEncryptedUnlocked(nextTokens) {
    if (!encryptionAvailable()) throw new CodexAuthError("secure_storage");
    const directory = path.dirname(encryptedPath);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      const encrypted = safeStorage.encryptString(storedJson(nextTokens));
      if (!Buffer.isBuffer(encrypted)) throw new CodexAuthError("secure_storage");
      await writeAtomic(encryptedPath, encrypted);
    } catch (error) {
      throw error instanceof CodexAuthError ? error : new CodexAuthError("secure_storage");
    }
    const verified = await readEncrypted();
    if (verified === null || !sameTokens(nextTokens, verified))
      throw new CodexAuthError("secure_storage");
    return verified;
  }

  /** @param {CodexTokens} nextTokens */
  function writeEncrypted(nextTokens) {
    return mutateStorage(() => writeEncryptedUnlocked(nextTokens));
  }

  /** @param {CodexTokens} expected */
  function removeEncryptedIfMatches(expected) {
    return mutateStorage(async () => {
      const current = await readEncrypted().catch(() => null);
      if (sameTokens(current, expected)) await fs.rm(encryptedPath, { force: true });
    });
  }

  async function loadTokens() {
    if (tokens !== undefined) return tokens;
    if (loadPromise) return loadPromise;
    const generation = authGeneration;
    loadPromise = (async () => {
      if (!encryptionAvailable()) throw new CodexAuthError("secure_storage");
      return readEncrypted();
    })()
      .then(async (value) => {
        if (generation !== authGeneration) {
          if (value) await removeEncryptedIfMatches(value).catch(() => {});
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

  /**
   * @param {Record<string, string>} form
   * @param {{ signal?: AbortSignal, refresh?: boolean }} [options]
   * @returns {Promise<unknown>}
   */
  async function postToken(form, { signal, refresh = false } = {}) {
    let response;
    try {
      const timeoutSignal = AbortSignal.timeout(TOKEN_TIMEOUT_MS);
      response = await fetchImpl(`${DEFAULT_ISSUER}/oauth/token`, {
        method: "POST",
        headers: {
          "Content-Type": refresh ? "application/json" : "application/x-www-form-urlencoded"
        },
        body: refresh ? JSON.stringify(form) : new URLSearchParams(form),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
      });
    } catch {
      throw new CodexAuthError("token_exchange");
    }
    if (!response?.ok) {
      if (refresh) {
        const value = await response.json().catch(() => null);
        if (response?.status === 401 || hasPermanentRefreshCode(value)) {
          throw new CodexAuthError("permanent_refresh");
        }
      }
      throw new CodexAuthError("token_exchange");
    }
    try {
      return await response.json();
    } catch {
      throw new CodexAuthError("token_exchange");
    }
  }

  /** @param {string} code @param {string} redirectUri @param {string} verifier @param {AbortSignal} signal */
  async function exchangeCode(code, redirectUri, verifier, signal) {
    const value = await postToken(
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: CLIENT_ID,
        code_verifier: verifier
      },
      { signal }
    );
    return tokensFromResponse(value);
  }

  /** @param {Readonly<CodexTokens>} current @param {number} generation @param {AbortSignal} signal */
  async function refresh(current, generation, signal) {
    try {
      const value = await postToken(
        {
          grant_type: "refresh_token",
          refresh_token: current.refresh,
          client_id: CLIENT_ID
        },
        { signal, refresh: true }
      );
      const returnedAccountId = accountIdFromResponse(value);
      if (current.accountId && returnedAccountId && returnedAccountId !== current.accountId) {
        throw new CodexAuthError("permanent_refresh");
      }
      const next = tokensFromResponse(value, current.refresh, current.accountId);
      if (generation !== authGeneration || signal.aborted) throw new CodexAuthError("cancelled");
      const verified = await writeEncrypted(next);
      if (generation !== authGeneration) {
        await removeEncryptedIfMatches(verified).catch(() => {});
        throw new CodexAuthError("cancelled");
      }
      if (signal.aborted) throw new CodexAuthError("cancelled");
      tokens = verified;
      issue = null;
      notify();
      return verified;
    } catch (error) {
      if (error instanceof CodexAuthError && error.code === "permanent_refresh") {
        if (generation === authGeneration) {
          authGeneration += 1;
          tokens = null;
          issue = null;
          await mutateStorage(() => fs.rm(encryptedPath, { force: true }));
          notify();
        }
      }
      throw error;
    }
  }

  /** @param {import("node:http").ServerResponse} response @param {boolean} ok */
  function respond(response, ok) {
    if (response.headersSent) return;
    const body = successPage(ok);
    response.writeHead(ok ? 200 : 400, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"
    });
    response.end(body);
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

  /** @param {import("node:http").IncomingMessage} request @param {import("node:http").ServerResponse} response */
  async function handleCallback(request, response) {
    const target = pending;
    if (!target || request.method !== "GET") {
      response.writeHead(404).end();
      return;
    }
    let callback;
    try {
      callback = new URL(String(request.url), target.redirectUri);
    } catch {
      response.writeHead(404).end();
      return;
    }
    if (callback.pathname !== CALLBACK_PATH) {
      response.writeHead(404).end();
      return;
    }
    if (target.completing) {
      response.writeHead(409).end();
      return;
    }
    target.completing = true;

    const state = callback.searchParams.get("state");
    if (state !== target.state) {
      respond(response, false);
      finishLogin(target, "disconnected", STATUS_MESSAGES.oauth_state);
      return;
    }
    const oauthError = callback.searchParams.get("error");
    if (oauthError) {
      respond(response, false);
      finishLogin(target, "disconnected", STATUS_MESSAGES.oauth_denied);
      return;
    }
    const code = callback.searchParams.get("code");
    if (!code) {
      respond(response, false);
      finishLogin(target, "disconnected", STATUS_MESSAGES.oauth_state);
      return;
    }

    try {
      const exchanged = await exchangeCode(
        code,
        target.redirectUri,
        target.verifier,
        target.abort.signal
      );
      if (
        pending !== target ||
        target.generation !== authGeneration ||
        target.abort.signal.aborted
      ) {
        respond(response, false);
        return;
      }
      const verified = await writeEncrypted(exchanged);
      if (
        pending !== target ||
        target.generation !== authGeneration ||
        target.abort.signal.aborted
      ) {
        await removeEncryptedIfMatches(verified).catch(() => {});
        respond(response, false);
        return;
      }
      tokens = verified;
      issue = null;
      respond(response, true);
      finishLogin(target, "connected");
    } catch {
      respond(response, false);
      finishLogin(target, "disconnected", STATUS_MESSAGES.token_exchange);
    }
  }

  /** @returns {Promise<CodexStatus>} */
  async function beginSignIn() {
    await loadTokens();
    if (issue) return snapshot();
    if (tokens) return snapshot();

    const verifier = base64Url(crypto.randomBytes(64));
    const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
    const state = base64Url(crypto.randomBytes(32));
    /** @type {import("node:http").Server | undefined} */
    let server;
    try {
      const listening = http.createServer((request, response) => {
        void handleCallback(request, response);
      });
      server = listening;
      await /** @type {Promise<void>} */ (
        new Promise((resolve, reject) => {
          /** @param {unknown} error */
          const onError = (error) => reject(error);
          listening.once("error", onError);
          listening.listen(CALLBACK_PORT, CALLBACK_HOST, () => {
            listening.off("error", onError);
            resolve();
          });
        })
      );
    } catch {
      server?.close();
      return Object.freeze({ state: "disconnected", message: STATUS_MESSAGES.callback_server });
    }

    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : CALLBACK_PORT;
    const redirectUri = `http://localhost:${actualPort}${CALLBACK_PATH}`;
    const authorize = new URL("/oauth/authorize", DEFAULT_ISSUER);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      scope: "openid profile email offline_access",
      code_challenge: challenge,
      code_challenge_method: "S256",
      id_token_add_organizations: "true",
      codex_cli_simplified_flow: "true",
      state,
      originator: "arden"
    }).toString();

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
          finishLogin(target, "disconnected", STATUS_MESSAGES.timeout);
        }, LOGIN_TIMEOUT_MS)
      };
      pending = target;
    });
    notify();

    try {
      await openExternal(authorize.href);
    } catch {
      const target = pending;
      if (target) finishLogin(target, "disconnected", STATUS_MESSAGES.browser);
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
    // Split the wait into its two parts: reading the saved tokens (file and
    // Keychain) and the network refresh. `refreshMs` is null when none ran.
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
    if (target) finishLogin(target, "disconnected", STATUS_MESSAGES.cancelled);
    tokens = null;
    issue = null;
    try {
      await mutateStorage(() => fs.rm(encryptedPath, { force: true }));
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
    if (target) finishLogin(target, "disconnected", STATUS_MESSAGES.cancelled);
  }

  return Object.freeze({ status, signIn, signOut, getCredential, dispose });
}

module.exports = {
  createCodexAuth
};
