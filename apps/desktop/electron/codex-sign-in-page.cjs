const crypto = require("node:crypto");
const http = require("node:http");
const { base64Url } = require("./codex-tokens.cjs");
const { CLIENT_ID, DEFAULT_ISSUER } = require("./codex-token-requests.cjs");
const { HTTP_STATUS } = require("./http-values.cjs");

const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = "/auth/callback";

/** @param {boolean} ok */
function successPage(ok) {
  const title = ok ? "Authorization successful" : "Authorization failed";
  const detail = ok
    ? "You can close this window and return to Arden."
    : "Return to Arden and try again.";
  return `<!doctype html><html><head><meta charset="utf-8"><title>Arden — Codex</title></head><body style="font-family:system-ui;padding:48px;background:#131010;color:#f1ecec"><h1>${title}</h1><p>${detail}</p><script>setTimeout(()=>window.close(),2000)</script></body></html>`;
}

/** @param {import("node:http").ServerResponse} response @param {boolean} ok */
function respond(response, ok) {
  if (response.headersSent) return;
  const body = successPage(ok);
  response.writeHead(ok ? HTTP_STATUS.ok : HTTP_STATUS.badRequest, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"
  });
  response.end(body);
}

function newPkceSession() {
  const verifier = base64Url(crypto.randomBytes(64));
  const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
  const state = base64Url(crypto.randomBytes(32));
  return { verifier, challenge, state };
}

/** @param {(request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => void} onRequest */
async function listenOnCallbackPort(onRequest) {
  const listening = http.createServer(onRequest);
  try {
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
    listening.close();
    return null;
  }
  const address = listening.address();
  const port = typeof address === "object" && address ? address.port : CALLBACK_PORT;
  return { server: listening, redirectUri: `http://localhost:${port}${CALLBACK_PATH}` };
}

/** @param {{ redirectUri: string, challenge: string, state: string }} input */
function authorizeUrl({ redirectUri, challenge, state }) {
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
  return authorize;
}

module.exports = { CALLBACK_PATH, authorizeUrl, listenOnCallbackPort, newPkceSession, respond };
