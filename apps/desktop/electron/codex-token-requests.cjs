const { readJsonBody } = require("./unknown.cjs");
const {
  CodexAuthError,
  PERMANENT_REFRESH,
  accountIdFromResponse,
  hasPermanentRefreshCode,
  tokensFromResponse
} = require("./codex-tokens.cjs");

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const DEFAULT_ISSUER = "https://auth.openai.com";
const TOKEN_TIMEOUT_MS = 30_000;
const UNAUTHORIZED = 401;
const GRANT = Object.freeze({ code: "authorization_code", refresh: "refresh_token" });
const CONTENT_TYPE = Object.freeze({
  json: "application/json",
  form: "application/x-www-form-urlencoded"
});

/** @param {{ fetch: (input: string, init: RequestInit) => Promise<Response> }} options */
function createCodexTokenRequests({ fetch: fetchImpl }) {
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
        headers: { "Content-Type": refresh ? CONTENT_TYPE.json : CONTENT_TYPE.form },
        body: refresh ? JSON.stringify(form) : new URLSearchParams(form),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
      });
    } catch {
      throw new CodexAuthError("token_exchange");
    }
    if (!response?.ok) {
      if (refresh) {
        const value = await readJsonBody(response).catch(() => null);
        if (response?.status === UNAUTHORIZED || hasPermanentRefreshCode(value)) {
          throw new CodexAuthError(PERMANENT_REFRESH);
        }
      }
      throw new CodexAuthError("token_exchange");
    }
    try {
      return await readJsonBody(response);
    } catch {
      throw new CodexAuthError("token_exchange");
    }
  }

  /** @param {string} code @param {string} redirectUri @param {string} verifier @param {AbortSignal} signal */
  async function exchangeCode(code, redirectUri, verifier, signal) {
    const value = await postToken(
      {
        grant_type: GRANT.code,
        code,
        redirect_uri: redirectUri,
        client_id: CLIENT_ID,
        code_verifier: verifier
      },
      { signal }
    );
    return tokensFromResponse(value);
  }

  /** @param {Readonly<import("./codex-tokens.cjs").CodexTokens>} current @param {AbortSignal} signal */
  async function refreshTokens(current, signal) {
    const value = await postToken(
      { grant_type: GRANT.refresh, refresh_token: current.refresh, client_id: CLIENT_ID },
      { signal, refresh: true }
    );
    const returnedAccountId = accountIdFromResponse(value);
    if (current.accountId && returnedAccountId && returnedAccountId !== current.accountId) {
      throw new CodexAuthError(PERMANENT_REFRESH);
    }
    return tokensFromResponse(value, current.refresh, current.accountId);
  }

  return { exchangeCode, refreshTokens };
}

module.exports = { CLIENT_ID, DEFAULT_ISSUER, createCodexTokenRequests };
