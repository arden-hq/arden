const { parseScopeSnapshot } = require("./browser-scope.cjs");
const { BrowserToolHostError } = require("./browser-tool-errors.cjs");
const { createBrowserPointer } = require("./browser-pointer.cjs");
const { record, string } = require("./browser-tool-fields.cjs");
const { wakeForTool } = require("./browser-residency.cjs");
const { targetAnswerer } = require("./browser-target.cjs");
const { answerForAgent } = require("./browser-permissions.cjs");
const { createSiteSecretTools } = require("./browser-secret-fill.cjs");
const { refuseHandedOver } = require("./browser-card-gate.cjs");
const { createBrowserLearningCapture } = require("./browser-procedure-learning.cjs");
const { boundOutput } = require("./browser-tool-output.cjs");
const { OPERATION_TYPE, parseOperation } = require("./browser-tool-operation.cjs");
const { pageAction, pointerAction, uploadFiles } = require("./browser-tool-act.cjs");
const { takeScreenshot, takeSnapshot, waitOnTab } = require("./browser-tool-observe.cjs");
const { closeTab, listTabsOutput, openTab } = require("./browser-tool-tabs.cjs");
const { requireSessionTab, tabOrigin } = require("./browser-tool-session.cjs");

const SESSION_ID_MAX = 128;
/** @type {Set<string>} */
const TAB_BOUND_OPERATIONS = new Set([
  OPERATION_TYPE.open,
  OPERATION_TYPE.act,
  OPERATION_TYPE.pointer,
  OPERATION_TYPE.upload
]);

/**
 * @typedef {Pick<InstanceType<typeof import("./browser-manager.cjs").BrowserManager>,
 *   "listTabs" | "requireTab" | "navigate" | "selectTab" | "createTab" | "openLocalPage" | "closeTab" | "acquireAgentActivity" | "reportAgentPointer" | "noteAgentUse" | "downloads" | "wake" | "applyScope" | "hasSessionTab" | "permissions">} BrowserToolManager
 */
/** @typedef {Pick<InstanceType<typeof import("./agent-browser-adapter.cjs").AgentBrowserAdapter>, "execute" | "release" | "endSession">} BrowserToolAdapter */
/** @typedef {Pick<ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets>, "names" | "resolve" | "values" | "list">} BrowserSiteSecrets */
/** @typedef {Pick<ReturnType<typeof import("./vault-card-pay.cjs").createCardPayments>, "grantFor" | "resolveCard">} BrowserCardPayments */

/**
 * @param {{
 *   manager: BrowserToolManager,
 *   adapter: BrowserToolAdapter,
 *   siteSecrets?: () => BrowserSiteSecrets | null,
 *   cardPayments?: () => BrowserCardPayments | null,
 *   onTypedSecret?: (notice: { sessionId: string, origin: string }) => void,
 *   readTarget?: ReturnType<typeof import("./browser-target.cjs").createBrowserTargetReader>,
 * }} options
 */
function createBrowserToolHost({
  manager,
  adapter,
  siteSecrets = () => null,
  cardPayments = () => null,
  onTypedSecret = () => {},
  readTarget = async () => ({ context: null, crop: null })
}) {
  if (!manager || !adapter) throw new TypeError("Browser manager and adapter are required");
  const pointer = createBrowserPointer();
  const secrets = createSiteSecretTools({
    manager,
    adapter,
    siteSecrets,
    requireTab: (sessionId, tabRef) => requireSessionTab(manager, sessionId, tabRef),
    tabOrigin,
    onTypedSecret,
    cardPayments
  });
  const target = targetAnswerer({ manager, secrets, readTarget, requireSessionTab });
  const learning = createBrowserLearningCapture(manager);
  const host = { manager, adapter, secrets, pointer };

  /** @param {unknown} rawRequest @param {{ signal?: AbortSignal }} [options] @returns {Promise<{ result: string, preview: string, data?: Record<string, unknown> }>} */
  const run = async (rawRequest, { signal } = {}) => {
    const raw = record(rawRequest);
    const sessionId = string(raw?.sessionId, "browser session id", { max: SESSION_ID_MAX });
    const operation = parseOperation(raw?.operation);
    if (TAB_BOUND_OPERATIONS.has(operation.type)) {
      const tabRef = "tabRef" in operation ? operation.tabRef : undefined;
      if (tabRef !== undefined) requireSessionTab(manager, sessionId, tabRef);
      manager.noteAgentUse(sessionId, tabRef);
    }
    const startedAt = Date.now();
    const waking = wakeForTool(manager, sessionId, operation);
    if (waking) await waking;
    if (operation.type === OPERATION_TYPE.tabs) return listTabsOutput(manager, sessionId);
    const secretOutput = secrets.execute(sessionId, operation, signal);
    if (secretOutput !== undefined) return secretOutput;
    if (operation.type === OPERATION_TYPE.open)
      return openTab(manager, sessionId, operation, signal, startedAt);
    if (operation.type === OPERATION_TYPE.close) return closeTab(host, sessionId, operation.tabRef);
    if (operation.type === OPERATION_TYPE.snapshot)
      return takeSnapshot(host, sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.target) return target(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.screenshot)
      return takeScreenshot(host, sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.pointer)
      return pointerAction(host, sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.act && operation.secret === undefined)
      return pageAction(host, sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.upload)
      return uploadFiles(host, sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.wait)
      return waitOnTab(host, sessionId, operation, signal);
    throw new BrowserToolHostError("invalid_browser_request", "Unknown browser operation");
  };

  /** @type {Set<string>} */
  const busyTabs = new Set();

  /** @param {unknown} rawRequest @param {{ signal?: AbortSignal }} [options] */
  const execute = async (rawRequest, options) => {
    const raw = record(rawRequest);
    const sessionId = string(raw?.sessionId, "browser session id", { max: SESSION_ID_MAX });
    const operation = parseOperation(raw?.operation);
    refuseHandedOver(manager, operation);
    if (operation.type === OPERATION_TYPE.permission) {
      if (raw?.scope !== undefined) manager.applyScope(parseScopeSnapshot(raw.scope));
      return answerForAgent(manager, { sessionId, operation });
    }
    const tabRef = record(raw?.operation)?.tabRef;
    if (typeof tabRef === "string" && busyTabs.has(tabRef)) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "Another browser operation is using this tab",
        { retryable: true }
      );
    }
    if (typeof tabRef === "string") busyTabs.add(tabRef);
    try {
      if (raw?.scope !== undefined) manager.applyScope(parseScopeSnapshot(raw.scope));
      return boundOutput(
        await learning.capture(raw?.sessionId, record(raw?.operation), () =>
          secrets.redact(raw?.sessionId, tabRef, () => run(rawRequest, options))
        )
      );
    } finally {
      if (typeof tabRef === "string") busyTabs.delete(tabRef);
    }
  };
  return Object.freeze({ execute });
}

module.exports = { createBrowserToolHost };
