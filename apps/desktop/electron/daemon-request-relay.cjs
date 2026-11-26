const { browserErrorPayload } = require("./browser-tool-errors.cjs");
const { parseBrowserCancel, parseBrowserDaemonRequest } = require("./browser-tool-operation.cjs");
const {
  executeCredentialVaultRequest,
  parseCredentialVaultRequest
} = require("./credential-vault-broker.cjs");
const { brokerCredential, daemonCredentialRequest } = require("./daemon-messages.cjs");

const RESPONSE = Object.freeze({
  browser: "browser_response",
  credential: "credential_response",
  vault: "credential_vault_response"
});
const VAULT_REQUEST = Object.freeze({ request: "request" });

/**
 * @typedef {{
 *   child: import("electron").UtilityProcess,
 *   brokerAbort: AbortController,
 *   credentialRequests: Set<string>,
 *   credentialVaultRequests: Set<string>,
 *   browserRequests: Map<string, AbortController>,
 * }} RelayedDaemon
 */
/**
 * @typedef {{
 *   running: RelayedDaemon,
 *   live: () => boolean,
 *   ready: () => boolean,
 *   log: (event: string, extra?: Record<string, unknown>) => void,
 * }} RelayContext
 */

/**
 * @param {{
 *   credentialBroker: (request: { forceRefresh: boolean, signal: AbortSignal }) => Promise<unknown>,
 *   credentialVault: unknown,
 *   browserBroker: (request: import("./server-supervisor-config.cjs").BrowserBrokerRequest) => unknown,
 * }} brokers
 */
function createRequestRelay({ credentialBroker, credentialVault, browserBroker }) {
  /**
   * @param {RelayContext} context
   * @param {{ delete(id: string): unknown }} pending
   * @param {string} requestId
   * @param {string} type
   * @param {Promise<Record<string, unknown>>} work
   * @param {() => void} [beforeSend]
   */
  function relay({ running, live }, pending, requestId, type, work, beforeSend) {
    void work.then((response) => {
      pending.delete(requestId);
      if (!live()) return;
      try {
        beforeSend?.();
        running.child.postMessage({ type, requestId, ...response });
      } catch {}
    });
  }

  /** @param {RelayContext} context @param {{ requestId: string, sessionId: string, scope: import("@arden-hq/protocol/browser-scope").BrowserScopeSnapshot, operation: import("./browser-tool-operation.cjs").BrowserOperation }} request */
  function relayBrowser(context, request) {
    const { running } = context;
    if (running.browserRequests.has(request.requestId)) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    running.brokerAbort.signal.addEventListener("abort", abort, { once: true });
    running.browserRequests.set(request.requestId, controller);
    const work = Promise.resolve()
      .then(() =>
        browserBroker({
          sessionId: request.sessionId,
          scope: request.scope,
          operation: request.operation,
          signal: controller.signal
        })
      )
      .then((output) => ({ ok: true, output }))
      .catch((cause) => ({ ok: false, error: browserErrorPayload(cause) }))
      .finally(() => running.brokerAbort.signal.removeEventListener("abort", abort));
    relay(context, running.browserRequests, request.requestId, RESPONSE.browser, work);
  }

  /** @param {RelayContext} context @param {{ requestId: string, forceRefresh: boolean }} request */
  function relayCredential(context, request) {
    const { running } = context;
    if (running.credentialRequests.has(request.requestId)) return;
    if (!context.ready()) context.log("credential_requested");
    running.credentialRequests.add(request.requestId);
    const work = Promise.resolve()
      .then(() =>
        credentialBroker({ forceRefresh: request.forceRefresh, signal: running.brokerAbort.signal })
      )
      .then((value) => ({ ok: true, credential: brokerCredential(value) }))
      .catch(() => ({ ok: false }));
    relay(context, running.credentialRequests, request.requestId, RESPONSE.credential, work, () => {
      if (!context.ready()) context.log("credential_resolved");
    });
  }

  /** @param {RelayContext} context @param {NonNullable<ReturnType<typeof parseCredentialVaultRequest>>} request */
  function relayVault(context, request) {
    const { running } = context;
    const requestId =
      request.kind === VAULT_REQUEST.request ? request.request.requestId : request.requestId;
    if (running.credentialVaultRequests.has(requestId)) return;
    running.credentialVaultRequests.add(requestId);
    const execution =
      request.kind === VAULT_REQUEST.request
        ? executeCredentialVaultRequest(credentialVault, request.request)
        : Promise.reject(new TypeError("Invalid credential vault request"));
    const work = execution.then((value) => ({ ok: true, value })).catch(() => ({ ok: false }));
    relay(context, running.credentialVaultRequests, requestId, RESPONSE.vault, work);
  }

  /** @param {unknown} message @param {RelayContext} context */
  return function handleRequest(message, context) {
    const cancel = parseBrowserCancel(message);
    if (cancel !== null) {
      context.running.browserRequests.get(cancel.requestId)?.abort();
      return true;
    }
    const browser = parseBrowserDaemonRequest(message);
    if (browser !== null) {
      relayBrowser(context, browser);
      return true;
    }
    const credential = daemonCredentialRequest(message);
    if (credential !== null) {
      relayCredential(context, credential);
      return true;
    }
    const vault = parseCredentialVaultRequest(message);
    if (vault !== null) {
      relayVault(context, vault);
      return true;
    }
    return false;
  };
}

module.exports = { createRequestRelay };
