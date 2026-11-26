const { BrowserToolHostError, hostError } = require("./browser-tool-errors.cjs");
const { captureBrowserScreenshot } = require("./browser-capture.cjs");
const { waitForDownload } = require("./browser-downloads.cjs");
const {
  agentData,
  boundPageData,
  renderAgentData,
  snapshotTargets
} = require("./browser-tool-output.cjs");
const { SNAPSHOT_MODE, WAIT_CONDITION } = require("./browser-tool-operation.cjs");
const { requireSessionTab, shownTab, tabOrigin } = require("./browser-tool-session.cjs");

const SNAPSHOT_TIMEOUT_MS = 30_000;

/**
 * @typedef {{
 *   manager: import("./browser-tool-host.cjs").BrowserToolManager,
 *   adapter: import("./browser-tool-host.cjs").BrowserToolAdapter,
 *   secrets: ReturnType<typeof import("./browser-secret-fill.cjs").createSiteSecretTools>,
 *   pointer: ReturnType<typeof import("./browser-pointer.cjs").createBrowserPointer>,
 * }} ObserveHost
 */

/**
 * @param {ObserveHost} host
 * @param {string} sessionId
 * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "snapshot" }>} operation
 * @param {AbortSignal | undefined} signal
 */
async function takeSnapshot({ manager, adapter, secrets }, sessionId, operation, signal) {
  try {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    const revision = tab.revision;
    const interactive = operation.mode === SNAPSHOT_MODE.interactive;
    const args = interactive ? ["-i", "-c"] : ["-c"];
    if (interactive && operation.depth !== undefined) args.push("-d", String(operation.depth));
    if (interactive && operation.scope !== undefined) args.push("-s", operation.scope);
    const page = agentData(
      await adapter.execute(tab.id, "snapshot", args, {
        signal,
        timeoutMs: SNAPSHOT_TIMEOUT_MS,
        maxOutputChars: operation.maxChars
      })
    );
    const shown = secrets.scrubPage(tab, page);
    const result = boundPageData(shown, operation.maxChars);
    const current = requireSessionTab(manager, sessionId, tab.id);
    if (current !== tab || current.revision !== revision) {
      throw new BrowserToolHostError(
        "stale_browser_snapshot",
        "The page changed while taking the snapshot; take a fresh snapshot before acting",
        { retryable: true }
      );
    }
    return {
      result: `Read browser tab ${tab.id}.`,
      preview: interactive ? "Browser snapshot" : "Read page",
      data: { tab: shownTab(manager, sessionId, tab.id), origin: tabOrigin(tab), snapshot: result },
      ...(interactive
        ? { observation: { tabRef: tab.id, revision, targets: snapshotTargets(shown) } }
        : {})
    };
  } catch (cause) {
    throw hostError(cause, "browser_snapshot_failed", "Browser snapshot failed", {
      retryable: true
    });
  }
}

/**
 * @param {ObserveHost} host
 * @param {string} sessionId
 * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "screenshot" }>} operation
 * @param {AbortSignal | undefined} signal
 */
async function takeScreenshot(
  { manager, adapter, secrets, pointer },
  sessionId,
  operation,
  signal
) {
  try {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    secrets.refuseScreenshot(tab);
    return await captureBrowserScreenshot({
      tab,
      adapter,
      pointer,
      annotated: operation.annotated,
      origin: tabOrigin(tab),
      signal
    });
  } catch (cause) {
    throw hostError(cause, "browser_screenshot_failed", "Browser screenshot failed", {
      retryable: true
    });
  }
}

/** @param {WaitOperation} operation @returns {string[]} */
function waitArgs(operation) {
  /** @type {Record<string, string | undefined>} */
  const flags = {
    [WAIT_CONDITION.text]: "--text",
    [WAIT_CONDITION.url]: "--url",
    [WAIT_CONDITION.load]: "--load"
  };
  const flag = flags[operation.condition];
  const args = flag === undefined ? [operation.value] : [flag, operation.value];
  args.push("--timeout", String(operation.timeoutMs));
  return args;
}

/** @typedef {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "wait", condition: Exclude<import("./browser-tool-operation.cjs").WaitCondition, "download"> }>} WaitOperation */

/**
 * @param {ObserveHost} host
 * @param {string} sessionId
 * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "wait" }>} operation
 * @param {AbortSignal | undefined} signal
 */
async function waitOnTab({ manager, adapter }, sessionId, operation, signal) {
  if (operation.condition === WAIT_CONDITION.download) {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    return waitForDownload(
      manager.downloads,
      tab.sessionId ?? tab.lastAgentSessionId ?? sessionId,
      operation,
      signal
    );
  }
  try {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    const result = agentData(
      await adapter.execute(tab.id, "wait", waitArgs(operation), {
        signal,
        timeoutMs: operation.timeoutMs
      })
    );
    return {
      result: renderAgentData(result),
      preview: "Browser ready",
      data: { tab_ref: tab.id, result }
    };
  } catch (cause) {
    throw hostError(cause, "browser_wait_failed", "Browser wait failed", { retryable: true });
  }
}

module.exports = { takeScreenshot, takeSnapshot, waitOnTab };
