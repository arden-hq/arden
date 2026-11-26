const fs = require("node:fs/promises");
const path = require("node:path");
const { BrowserToolHostError, hostError, safeDetail } = require("./browser-tool-errors.cjs");
const { cutText } = require("./vendor/std.cjs");
const { fieldOf } = require("./unknown.cjs");
const { resolveRoleByShownName, targetArgs, targetMiss } = require("./browser-targets.cjs");
const { agentData, renderAgentData } = require("./browser-tool-output.cjs");
const { ACTION, TARGET_KIND } = require("./browser-tool-act-request.cjs");
const {
  requireGrant,
  requireRevision,
  requireSessionTab,
  shownTab
} = require("./browser-tool-session.cjs");

const ACT_TIMEOUT_MS = 30_000;
const FOCUS_CLICK_TIMEOUT_MS = 10_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const MISS_DETAIL_LIMIT = 600;

/** @typedef {import("./browser-tool-act-request.cjs").BrowserTarget} BrowserTarget */
/**
 * @typedef {{
 *   manager: import("./browser-tool-host.cjs").BrowserToolManager,
 *   adapter: import("./browser-tool-host.cjs").BrowserToolAdapter,
 *   secrets: ReturnType<typeof import("./browser-secret-fill.cjs").createSiteSecretTools>,
 *   pointer: ReturnType<typeof import("./browser-pointer.cjs").createBrowserPointer>,
 * }} ActHost
 */

/**
 * @param {ActHost} host
 * @param {string} sessionId
 * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "pointer" }>} operation
 * @param {AbortSignal | undefined} signal
 */
async function pointerAction({ manager, pointer }, sessionId, operation, signal) {
  const tab = requireSessionTab(manager, sessionId, operation.tabRef);
  requireGrant(tab, operation, "Browser profile or origin changed");
  const release = manager.acquireAgentActivity(tab.id, operation.action);
  try {
    await pointer.execute(tab, operation, signal, (input) =>
      manager.reportAgentPointer(tab.id, input)
    );
    return {
      result: "Pointer action dispatched. Inspect the page before continuing.",
      preview: `Browser ${operation.action}`
    };
  } catch (cause) {
    const unknown = fieldOf(cause, "outcomeUnknown") === true;
    throw hostError(
      cause,
      unknown ? "browser_action_outcome_unknown" : "stale_browser_snapshot",
      "Pointer action failed",
      { outcomeUnknown: unknown, retryable: false }
    );
  } finally {
    release();
  }
}

/**
 * @param {import("./browser-tool-host.cjs").BrowserToolAdapter} adapter
 * @param {import("./browser-tab.cjs").BrowserTab} tab
 * @param {import("./browser-tool-act-request.cjs").BrowserPageAction} operation
 * @param {AbortSignal | undefined} signal
 */
function actDispatcher(adapter, tab, operation, signal) {
  /** @param {BrowserTarget | undefined} target */
  return async (target) => {
    if (operation.action === ACTION.press) {
      return adapter.execute(tab.id, "press", [operation.value], {
        signal,
        timeoutMs: ACT_TIMEOUT_MS
      });
    }
    if (operation.action === ACTION.scroll) {
      const args = [operation.direction ?? "down", String(operation.amount ?? 500)];
      return adapter.execute(tab.id, "scroll", args, { signal, timeoutMs: ACT_TIMEOUT_MS });
    }
    if (target === undefined) throw new Error("Browser action has no target");
    if ((operation.action === ACTION.fill || operation.action === ACTION.type) && target.nodeRef) {
      const click = targetArgs(target, "click");
      await adapter
        .execute(tab.id, click.command, click.args, { signal, timeoutMs: FOCUS_CLICK_TIMEOUT_MS })
        .catch(() => undefined);
    }
    const selected = operation.action === ACTION.select ? operation.values : [];
    const values =
      operation.action === ACTION.fill || operation.action === ACTION.type
        ? [operation.value]
        : selected;
    const { command, args } = targetArgs(target, operation.action, values);
    return adapter.execute(tab.id, command, args, { signal, timeoutMs: ACT_TIMEOUT_MS });
  };
}

/**
 * @param {ActHost} host
 * @param {string} sessionId
 * @param {import("./browser-tool-act-request.cjs").BrowserPageAction} operation
 * @param {AbortSignal | undefined} signal
 */
async function pageAction({ manager, adapter, secrets }, sessionId, operation, signal) {
  let attempted = false;
  try {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    requireGrant(
      tab,
      operation,
      "The approved browser profile or origin no longer matches this tab; inspect it again"
    );
    requireRevision(
      tab,
      operation,
      "The page changed since its interactive snapshot; take a fresh snapshot before acting"
    );
    await secrets.refuseTypedSecret(sessionId, tab, operation);
    const dispatch = actDispatcher(adapter, tab, operation, signal);
    tab.revision += 1;
    attempted = true;
    let reply = await dispatch(operation.target);
    if (targetMiss(reply) !== undefined && operation.target?.kind === TARGET_KIND.role) {
      const nodeRef = await resolveRoleByShownName(adapter, tab.id, operation.target, signal);
      if (nodeRef !== undefined) reply = await dispatch({ nodeRef, exact: true });
    }
    const miss = targetMiss(reply);
    if (miss !== undefined) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        `Nothing on the page was changed: ${cutText(safeDetail(miss, "no element matched the target"), MISS_DETAIL_LIMIT)} Take a fresh interactive snapshot and target the element by its node_ref.`
      );
    }
    const result = agentData(reply);
    return {
      result: `${renderAgentData(result)}\n\nTab: ${tab.id}`,
      preview: `Browser ${operation.action}`,
      data: { tab: shownTab(manager, sessionId, tab.id), result }
    };
  } catch (cause) {
    if (cause instanceof BrowserToolHostError) throw cause;
    if (attempted) {
      throw new BrowserToolHostError(
        "browser_action_outcome_unknown",
        `The browser action was dispatched but its outcome is unknown (${cutText(safeDetail(cause, "no reply"), MISS_DETAIL_LIMIT)}). Take a fresh interactive snapshot; do not repeat it blindly.`,
        { outcomeUnknown: true }
      );
    }
    throw hostError(cause, "browser_action_failed", "Browser action failed");
  }
}

/**
 * @param {ActHost} host
 * @param {string} sessionId
 * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "upload" }>} operation
 * @param {AbortSignal | undefined} signal
 */
async function uploadFiles({ manager, adapter }, sessionId, operation, signal) {
  let attempted = false;
  try {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    requireGrant(
      tab,
      operation,
      "The approved browser profile or site no longer matches this tab, so nothing was uploaded. Take a fresh snapshot and ask again."
    );
    requireRevision(
      tab,
      operation,
      "The page changed since its interactive snapshot, so nothing was uploaded. Take a fresh snapshot and ask again."
    );
    for (const file of operation.files) {
      const info = await fs.stat(file).catch(() => null);
      if (!info?.isFile()) {
        throw new BrowserToolHostError(
          "browser_action_failed",
          "A file to upload is no longer there, so nothing was uploaded."
        );
      }
    }
    tab.revision += 1;
    attempted = true;
    const result = agentData(
      await adapter.execute(tab.id, "upload", [operation.nodeRef, ...operation.files], {
        signal,
        timeoutMs: UPLOAD_TIMEOUT_MS
      })
    );
    const names = operation.files.map((file) => path.basename(file));
    return {
      result: `Put ${names.join(", ")} into the file field. Nothing is submitted until the form is sent; some sites start uploading as soon as a file is chosen.\n\nTab: ${tab.id}`,
      preview: names.length === 1 ? `Uploaded ${names[0]}` : `Uploaded ${names.length} files`,
      data: { tab: shownTab(manager, sessionId, tab.id), files: names, result }
    };
  } catch (cause) {
    if (attempted) {
      throw new BrowserToolHostError(
        "browser_action_outcome_unknown",
        "The upload was started but Arden couldn't confirm it. Take a fresh interactive snapshot to see whether the file is in the field; do not repeat it blindly.",
        { outcomeUnknown: true }
      );
    }
    throw hostError(cause, "browser_action_failed", "The upload failed; nothing was uploaded.");
  }
}

module.exports = { pageAction, pointerAction, uploadFiles };
