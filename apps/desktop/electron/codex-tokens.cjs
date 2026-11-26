const { fieldOf, isRecord, parseJsonText } = require("./unknown.cjs");

/** @type {"permanent_refresh"} */
const PERMANENT_REFRESH = "permanent_refresh";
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
  return code === PERMANENT_REFRESH ? undefined : STATUS_MESSAGES[code];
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
    const claims = parseJsonText(Buffer.from(parts[1], "base64url").toString("utf8"));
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

module.exports = {
  CodexAuthError,
  PERMANENT_REFRESH,
  STATUS_MESSAGES,
  accountIdFromResponse,
  base64Url,
  hasPermanentRefreshCode,
  issueMessage,
  parseStoredTokens,
  sameTokens,
  storedJson,
  tokensFromResponse
};
