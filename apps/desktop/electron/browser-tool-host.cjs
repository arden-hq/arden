const fs = require("node:fs/promises");
const path = require("node:path");
const { captureBrowserScreenshot } = require("./browser-capture.cjs");
const { refuseHandedOver } = require("./browser-card-gate.cjs");
const { createClipboardGuard } = require("./browser-clipboard-guard.cjs");
const { downloadStartedNote, waitForDownload } = require("./browser-downloads.ts");
const { createBrowserLearningCapture } = require("./browser-learning-capture.cjs");
const { answerForAgent } = require("./browser-permissions.ts");
const { createBrowserPointer } = require("./browser-pointer.cjs");
const { wakeForTool } = require("./browser-residency.ts");
const { parseScopeSnapshot } = require("./browser-scope.cjs");
const { createSiteSecretTools } = require("./browser-secret-fill.cjs");
const {
  actionMayNavigate,
  createAfterSnapshotAttacher,
  makeAbortError,
  probeStepNavigation,
  watchNavigation
} = require("./browser-settle.cjs");
const { targetAnswerer } = require("./browser-target.cjs");
const { resolveRoleByShownName, targetArgs, targetMiss } = require("./browser-targets.cjs");
const { ACTION, TARGET_KIND } = require("./browser-tool-act-request.cjs");
const { BrowserToolHostError, hostError, safeDetail } = require("./browser-tool-errors.cjs");
const { record, string } = require("./browser-tool-fields.cjs");
const {
  DISPOSITION,
  OPERATION_TYPE,
  SETTLE_MODE,
  SNAPSHOT_MODE,
  WAIT_CONDITION,
  parseOperation
} = require("./browser-tool-operation.cjs");
const {
  requireGrant,
  requireRevision,
  requireSessionTab,
  shownTab,
  tabOrigin
} = require("./browser-tool-session.cjs");
const { htmlPagePath } = require("./browser-url-policy.cjs");
const { fieldOf } = require("./unknown.cjs");
const { countOf, cutText } = require("./vendor/std.cjs");

const SESSION_ID_MAX = 128;
const MAX_RESULT_CHARS = 50_000;
const MAX_PREVIEW_CHARS = 500;
const SNAPSHOT_TIMEOUT_MS = 30_000;
const ACT_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const MISS_DETAIL_LIMIT = 600;
const GRANT_MISMATCH_MSG =
  "The approved browser profile or origin no longer matches this tab; inspect it again";
const STALE_SNAPSHOT_MSG =
  "The page changed since its interactive snapshot; take a fresh snapshot before acting";
const cancelError = () =>
  new BrowserToolHostError("browser_cancelled", "Browser request was cancelled", {
    retryable: true
  });
/** @type {Set<string>} */
const TAB_BOUND_OPERATIONS = new Set([
  OPERATION_TYPE.open,
  OPERATION_TYPE.act,
  OPERATION_TYPE.steps,
  OPERATION_TYPE.pointer,
  OPERATION_TYPE.upload
]);
/** @type {Set<string>} */
const MUTATING_OPERATIONS = new Set([
  OPERATION_TYPE.act,
  OPERATION_TYPE.steps,
  OPERATION_TYPE.pointer,
  OPERATION_TYPE.upload,
  OPERATION_TYPE.cardCheckout
]);

/**
 * @typedef {Pick<import("./browser-manager.ts").BrowserManager,
 *   "listTabs" | "requireTab" | "navigate" | "selectTab" | "createTab" | "openLocalPage" | "closeTab" | "acquireAgentActivity" | "reportAgentPointer" | "noteAgentUse" | "downloads" | "wake" | "applyScope" | "hasSessionTab" | "permissions">} BrowserToolManager
 * @typedef {Pick<InstanceType<typeof import("./browser-cdp-adapter.ts").DirectCdpAdapter>, "execute" | "release" | "endSession"> & {
 *   isAttached?: (tabRef: string, nodeRef: string, options?: { signal?: AbortSignal }) => Promise<boolean>,
 *   withIsolatedRefs?: <T>(tabRef: string, run: () => Promise<T>) => Promise<T>
 * }} BrowserToolAdapter
 * @typedef {Pick<ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets>, "names" | "resolve" | "resolveEntry" | "values" | "list">} BrowserSiteSecrets
 * @typedef {Pick<ReturnType<typeof import("./vault-card-pay.cjs").createCardPayments>, "grantFor" | "resolveCard">} BrowserCardPayments
 */

/** @param {unknown} result */
function agentData(result) {
  const input = record(result);
  if (input?.success === false) {
    throw new Error(typeof input.error === "string" ? input.error : "Browser command failed");
  }
  if (!input || !("data" in input)) return result;
  const inner = record(input.data);
  let data = input.data;
  if (inner) {
    const copy = { ...inner };
    delete copy.lifecycle;
    data = copy;
  }
  return input._boundary ? { untrusted_content: input._boundary, data } : data;
}

/** @param {string} text @param {number} max */
function truncateText(text, max) {
  if (text.length <= max) return text;
  const note = (/** @type {number} */ shown) =>
    // oxlint-disable-next-line arden/restricted-owner -- the note names how much was kept, so the model knows what it lost
    `\n[Truncated: showed ${shown} of ${text.length} characters.]`;
  const room = Math.max(0, max - note(max).length);
  let head = cutText(text, room, { suffix: "" });
  const lineEnd = head.lastIndexOf("\n");
  if (lineEnd > room * 0.6) head = head.slice(0, lineEnd);
  return `${head}${note(head.length)}`;
}

/** @param {unknown} value @param {number} maxChars @returns {unknown} */
function boundPageData(value, maxChars) {
  if (typeof value === "string") return truncateText(value, maxChars);
  const input = record(value);
  if (!input) return value;
  if ("untrusted_content" in input) {
    return { ...input, data: boundPageData(input.data, maxChars) };
  }
  /** @type {Record<string, unknown>} */
  const copy = { ...input };
  delete copy.refs;
  for (const key of ["snapshot", "content"]) {
    const text = copy[key];
    if (typeof text === "string" && text.length > maxChars) {
      copy[key] = truncateText(text, maxChars);
      copy.truncated = true;
    }
  }
  return copy;
}

/** @param {unknown} value */
const renderAgentData = (value) =>
  typeof value === "string" ? value : JSON.stringify(value ?? {}, null, 2);

/** @param {unknown} value @returns {Record<string, string>} */
function snapshotTargets(value) {
  const outer = record(value);
  const page = outer && "untrusted_content" in outer ? record(outer.data) : outer;
  const refs = record(page?.refs);
  /** @type {Record<string, string>} */
  const targets = {};
  let remaining = 24_000;
  for (const [ref, entry] of Object.entries(refs ?? {}).slice(0, 512)) {
    const target = record(entry);
    if (!/^e[1-9][0-9]*$/.test(ref) || typeof target?.role !== "string") continue;
    const role = target.role.slice(0, 64);
    const name = typeof target.name === "string" ? target.name : "";
    const label = truncateText(`${role} ${JSON.stringify(name)}`, 600);
    if (remaining < label.length + ref.length) break;
    targets[`@${ref}`] = label;
    remaining -= label.length + ref.length;
  }
  return targets;
}

/**
 * @param {{
 *   manager: BrowserToolManager,
 *   adapter: BrowserToolAdapter,
 *   clipboard?: import("./browser-clipboard-guard.cjs").ClipboardLike | null,
 *   siteSecrets?: () => BrowserSiteSecrets | null,
 *   cardPayments?: () => BrowserCardPayments | null,
 *   onTypedSecret?: (notice: { sessionId: string, origin: string }) => void,
 *   readTarget?: ReturnType<typeof import("./browser-target.cjs").createBrowserTargetReader>,
 * }} options
 */
function createBrowserToolHost({
  manager,
  adapter,
  clipboard = null,
  siteSecrets = () => null,
  cardPayments = () => null,
  onTypedSecret = () => {},
  readTarget = async () => ({ context: null, crop: null })
}) {
  if (!manager || !adapter) throw new TypeError("Browser manager and adapter are required");
  const pointer = createBrowserPointer();
  const clipboardGuard = createClipboardGuard(clipboard);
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
  const attachAfterSnapshot = createAfterSnapshotAttacher({
    manager,
    takeSnapshot: (sessionId, op, sig) => takeSnapshot(sessionId, op, sig)
  });

  /** @param {string} sessionId */
  const listTabsOutput = (sessionId) => {
    const tabs = manager.listTabs(sessionId);
    const lines = tabs.map(
      (tab) => `${tab.selected ? "*" : "-"} ${tab.tab_ref} — ${tab.title} — ${tab.url}`
    );
    return {
      result: tabs.length === 0 ? "No browser tabs are open." : lines.join("\n"),
      preview: countOf(tabs.length, "browser tab"),
      data: { tabs }
    };
  };

  /** @param {string} sessionId @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "open" }>} operation @param {AbortSignal | undefined} signal @param {number} startedAt */
  const openTab = async (sessionId, operation, signal, startedAt) => {
    /** @type {(() => void) | null} */
    let release = null;
    try {
      let baseOutput;
      let openedTabRef;
      try {
        const current =
          operation.disposition === DISPOSITION.current
            ? requireSessionTab(manager, sessionId, operation.tabRef)
            : null;
        let tab;
        if (current) {
          release = manager.acquireAgentActivity(current.id, "Opening page");
          tab = await manager.navigate(current.id, operation.url, { signal });
          manager.selectTab(current.id);
        } else if (/^file:/i.test(operation.url)) {
          tab = await manager.openLocalPage(htmlPagePath(operation.url), {
            sessionId,
            signal,
            agentAction: "Opening page"
          });
        } else {
          tab = await manager.createTab({
            profile_ref: operation.profileRef,
            session_ref: sessionId,
            url: operation.url,
            select: true,
            agentAction: "Opening page",
            signal
          });
        }
        const download = manager.downloads?.startedSince(sessionId, startedAt);
        openedTabRef = tab.tab_ref;
        baseOutput = {
          result: `Opened ${tab.url}\nTab: ${tab.tab_ref}\nTitle: ${tab.title}${download ? `\n${downloadStartedNote(download)}` : ""}`,
          preview: `Opened ${tab.title}`,
          data: download ? { tab, download } : { tab }
        };
      } catch (cause) {
        const download = manager.downloads?.startedSince(sessionId, startedAt);
        if (download) {
          return {
            result: downloadStartedNote(download),
            preview: `Downloading ${download.filename}`,
            data: { download }
          };
        }
        throw hostError(cause, "browser_navigation_failed", "Browser navigation failed", {
          retryable: true
        });
      }
      if (operation.after !== undefined && openedTabRef) {
        if (release === null) {
          release = manager.acquireAgentActivity(openedTabRef, "Reading page");
        }
        return await attachAfterSnapshot(sessionId, openedTabRef, baseOutput, operation.after, {
          settle: operation.after.settle ?? SETTLE_MODE.load,
          isMutation: false,
          signal
        });
      }
      return baseOutput;
    } finally {
      release?.();
    }
  };

  /** @param {string} sessionId @param {string} tabRef */
  const closeTab = (sessionId, tabRef) => {
    const tab = requireSessionTab(manager, sessionId, tabRef);
    const guest = tab.guest;
    const url = guest && !guest.isDestroyed() && tab.cardShop === null ? guest.getURL() : "";
    adapter.release(tab.id);
    manager.closeTab(tab.id);
    return {
      result: `Closed browser tab ${tab.id}.`,
      preview: "Closed tab",
      data: url ? { tab_ref: tab.id, tab: { url } } : { tab_ref: tab.id }
    };
  };

  /** @param {string} sessionId @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "snapshot" }>} operation @param {AbortSignal | undefined} signal */
  const takeSnapshot = async (sessionId, operation, signal) => {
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
        data: {
          tab: shownTab(manager, sessionId, tab.id),
          origin: tabOrigin(tab),
          snapshot: result
        },
        ...(interactive
          ? { observation: { tabRef: tab.id, revision, targets: snapshotTargets(shown) } }
          : {})
      };
    } catch (cause) {
      if (signal?.aborted) throw cancelError();
      throw hostError(cause, "browser_snapshot_failed", "Browser snapshot failed", {
        retryable: true
      });
    }
  };

  /** @param {string} sessionId @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "screenshot" }>} operation @param {AbortSignal | undefined} signal */
  const takeScreenshot = async (sessionId, operation, signal) => {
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
  };

  /** @param {string} sessionId @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "wait" }>} operation @param {AbortSignal | undefined} signal */
  const waitOnTab = async (sessionId, operation, signal) => {
    if (operation.condition === WAIT_CONDITION.download) {
      const tab = requireSessionTab(manager, sessionId, operation.tabRef);
      return waitForDownload(
        manager.downloads,
        tab.sessionId ?? tab.lastAgentSessionId ?? sessionId,
        operation,
        signal
      );
    }
    /** @type {(() => void) | null} */
    let release = null;
    try {
      let tab;
      let baseOutput;
      try {
        tab = requireSessionTab(manager, sessionId, operation.tabRef);
        if (operation.after !== undefined) {
          release = manager.acquireAgentActivity(tab.id, "Waiting for page");
        }
        /** @type {Record<string, string | undefined>} */
        const flags = {
          [WAIT_CONDITION.text]: "--text",
          [WAIT_CONDITION.url]: "--url",
          [WAIT_CONDITION.load]: "--load"
        };
        const flag = flags[operation.condition];
        const args = flag === undefined ? [operation.value] : [flag, operation.value];
        args.push("--timeout", String(operation.timeoutMs));
        const result = agentData(
          await adapter.execute(tab.id, "wait", args, {
            signal,
            timeoutMs: operation.timeoutMs + 2_000
          })
        );
        baseOutput = {
          result: renderAgentData(result),
          preview: "Browser ready",
          data: { tab_ref: tab.id, result }
        };
      } catch (cause) {
        throw hostError(cause, "browser_wait_failed", "Browser wait failed", { retryable: true });
      }
      if (operation.after !== undefined) {
        return await attachAfterSnapshot(sessionId, tab.id, baseOutput, operation.after, {
          settle: operation.after.settle ?? SETTLE_MODE.none,
          isMutation: false,
          signal
        });
      }
      return baseOutput;
    } finally {
      release?.();
    }
  };

  /** @param {string} sessionId @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "pointer" }>} operation @param {AbortSignal | undefined} signal */
  const pointerAction = async (sessionId, operation, signal) => {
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
  };

  /** @param {import("./browser-tab.cjs").BrowserTab} tab @param {import("./browser-tool-act-request.cjs").BrowserStepItem} step @param {AbortSignal | undefined} signal @param {string} expectedOrigin */
  const dispatchStep = async (tab, step, signal, expectedOrigin) => {
    const beforeGuest = tab.guest;
    const expectedRevision = tab.revision;
    /** @param {import("./browser-tool-act-request.cjs").BrowserTarget | undefined} actTarget */
    const dispatch = async (actTarget) => {
      if (step.action === ACTION.press) {
        return adapter.execute(tab.id, "press", [step.value], {
          signal,
          timeoutMs: ACT_TIMEOUT_MS
        });
      }
      if (step.action === ACTION.scroll) {
        return adapter.execute(
          tab.id,
          "scroll",
          [step.direction ?? "down", String(step.amount ?? 500)],
          { signal, timeoutMs: ACT_TIMEOUT_MS }
        );
      }
      if (actTarget === undefined) throw new Error("Browser action has no target");
      const selected = step.action === ACTION.select ? step.values : [];
      const values =
        step.action === ACTION.fill || step.action === ACTION.type ? [step.value] : selected;
      const { command, args } = targetArgs(actTarget, step.action, values);
      return adapter.execute(tab.id, command, args, { signal, timeoutMs: ACT_TIMEOUT_MS });
    };
    let reply = await dispatch(step.target);
    if (targetMiss(reply) !== undefined && step.target?.kind === TARGET_KIND.role) {
      const target = step.target;
      const resolveFallback = async () => {
        const nodeRef = await resolveRoleByShownName(adapter, tab.id, target, signal);
        if (signal?.aborted) {
          throw new BrowserToolHostError("browser_cancelled", "Browser request was cancelled", {
            retryable: true
          });
        }
        if (nodeRef === undefined) return reply;
        if (
          tab.guest !== beforeGuest ||
          tab.ownership !== "agent" ||
          tabOrigin(tab) !== expectedOrigin
        ) {
          throw new BrowserToolHostError("browser_grant_mismatch", GRANT_MISMATCH_MSG);
        }
        if (tab.revision !== expectedRevision) {
          throw new BrowserToolHostError("stale_browser_snapshot", STALE_SNAPSHOT_MSG, {
            retryable: true
          });
        }
        return dispatch({ nodeRef, exact: true });
      };
      reply =
        typeof adapter.withIsolatedRefs === "function"
          ? await adapter.withIsolatedRefs(tab.id, resolveFallback)
          : await resolveFallback();
    }
    return reply;
  };

  /** @param {string} sessionId @param {{ tabRef: string, profileRef: string, origin: string, expectedRevision: number }} operation @param {import("./browser-tab.cjs").BrowserTab} [expectedTab] */
  const requireWritableTab = (sessionId, operation, expectedTab) => {
    const tab = requireSessionTab(manager, sessionId, operation.tabRef);
    if (expectedTab !== undefined && tab !== expectedTab) {
      throw new BrowserToolHostError("browser_grant_mismatch", GRANT_MISMATCH_MSG);
    }
    requireGrant(tab, operation, GRANT_MISMATCH_MSG);
    requireRevision(tab, operation, STALE_SNAPSHOT_MSG);
    return tab;
  };

  /** @param {string} sessionId @param {import("./browser-tool-act-request.cjs").BrowserPageAction} operation @param {AbortSignal | undefined} signal */
  const pageAction = async (sessionId, operation, signal) => {
    /** @type {(() => void) | null} */
    let release = null;
    /** @type {ReturnType<typeof watchNavigation> | null} */
    let watcher = null;
    try {
      let tab;
      let baseOutput;
      let attempted = false;
      try {
        tab = requireWritableTab(sessionId, operation);
        await secrets.refuseTypedSecret(sessionId, tab, operation);
        if (signal?.aborted) throw makeAbortError();
        requireWritableTab(sessionId, operation, tab);
        if (operation.after !== undefined) {
          release = manager.acquireAgentActivity(tab.id, `Browser ${operation.action}`);
          watcher = watchNavigation(tab.guest);
        }
        tab.revision += 1;
        attempted = true;
        const reply = await dispatchStep(tab, operation, signal, operation.origin);
        const miss = targetMiss(reply);
        if (miss !== undefined) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            `Nothing on the page was changed: ${cutText(safeDetail(miss, "no element matched the target"), MISS_DETAIL_LIMIT)} Take a fresh interactive snapshot and target the element by its node_ref.`
          );
        }
        const result = agentData(reply);
        baseOutput = {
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
      if (operation.after !== undefined) {
        const settle =
          operation.after.settle ??
          (actionMayNavigate(operation) ? SETTLE_MODE.auto : SETTLE_MODE.none);
        return await attachAfterSnapshot(sessionId, tab.id, baseOutput, operation.after, {
          settle,
          isMutation: true,
          watcher,
          signal
        });
      }
      return baseOutput;
    } finally {
      watcher?.dispose();
      release?.();
    }
  };

  /** @param {string} sessionId @param {import("./browser-tool-act-request.cjs").BrowserStepsOperation} operation @param {AbortSignal | undefined} signal */
  const executeSteps = async (sessionId, operation, signal) => {
    const tab = requireWritableTab(sessionId, operation);
    for (const step of operation.steps) {
      await secrets.refuseTypedSecret(sessionId, tab, step);
    }
    if (signal?.aborted) throw cancelError();
    requireWritableTab(sessionId, operation, tab);
    const release = manager.acquireAgentActivity(tab.id, "Running steps");
    const watcher = watchNavigation(tab.guest);
    const currentGuestUrl = () => (tab.guest && !tab.guest.isDestroyed() ? tab.guest.getURL() : "");
    const initialUrl = currentGuestUrl();
    tab.revision += 1;
    const stepRevision = tab.revision;
    let completedSteps = 0;
    let anyMayNavigate = false;
    let outcomeUnknown = false;
    /** @type {"navigated" | "target_detached" | "step_failed" | "cancelled" | "outcome_unknown" | undefined} */
    let stoppedReason;
    /** @type {number | undefined} */
    let failedStep;
    /** @type {string | undefined} */
    let failedError;
    /** @param {"step_failed" | "cancelled" | "outcome_unknown"} reason @param {number} stepNum @param {unknown} cause @param {string} [fallback] */
    const stopWith = (reason, stepNum, cause, fallback = "Browser step failed") => {
      stoppedReason = reason;
      outcomeUnknown = reason === "outcome_unknown";
      failedStep = stepNum;
      failedError = cutText(safeDetail(cause, fallback), MISS_DETAIL_LIMIT);
    };
    const hasNavigated = () =>
      currentGuestUrl() !== initialUrl ||
      tab.revision !== stepRevision ||
      watcher.hasNavStarted() ||
      watcher.hasInPageNav();
    /** @param {number} index */
    const checkBeforeDispatch = (index) => {
      if (signal?.aborted) {
        if (completedSteps === 0) throw cancelError();
        stopWith("cancelled", index + 1, "Browser request was cancelled");
        return false;
      }
      let liveTab;
      try {
        liveTab = requireSessionTab(manager, sessionId, operation.tabRef);
      } catch (cause) {
        if (completedSteps === 0) throw cause;
        stopWith("step_failed", index + 1, cause, "Browser control belongs to the user");
        return false;
      }
      if (liveTab !== tab || tab.profileId !== operation.profileRef) {
        if (completedSteps === 0) {
          throw new BrowserToolHostError("browser_grant_mismatch", GRANT_MISMATCH_MSG);
        }
        stopWith("step_failed", index + 1, GRANT_MISMATCH_MSG);
        return false;
      }
      if (index === 0) {
        if (tabOrigin(tab) !== operation.origin) {
          throw new BrowserToolHostError("browser_grant_mismatch", GRANT_MISMATCH_MSG);
        }
        if (hasNavigated()) {
          throw new BrowserToolHostError("stale_browser_snapshot", STALE_SNAPSHOT_MSG, {
            retryable: true
          });
        }
        return true;
      }
      if (hasNavigated() || tabOrigin(tab) !== operation.origin) {
        stoppedReason = "navigated";
        return false;
      }
      return true;
    };
    try {
      for (let i = 0; i < operation.steps.length; i += 1) {
        const step = operation.steps[i];
        let stepDispatched = false;
        if (!checkBeforeDispatch(i)) break;
        try {
          await secrets.refuseTypedSecret(sessionId, tab, step);
        } catch (cause) {
          if (completedSteps === 0) throw cause;
          stopWith("step_failed", i + 1, cause, "Browser step was refused");
          break;
        }
        if (
          i > 0 &&
          step.target?.nodeRef !== undefined &&
          typeof adapter.isAttached === "function"
        ) {
          let attached = false;
          let aborted = false;
          try {
            attached = await adapter.isAttached(tab.id, step.target.nodeRef, { signal });
          } catch (cause) {
            aborted = fieldOf(cause, "name") === "AbortError";
          }
          if (!attached) {
            if (signal?.aborted || aborted) {
              stopWith("cancelled", i + 1, "Browser request was cancelled");
            } else if (tab.ownership !== "agent") {
              stopWith("step_failed", i + 1, "Browser control belongs to the user");
            } else stoppedReason = "target_detached";
            break;
          }
        }
        if (!checkBeforeDispatch(i)) break;
        try {
          if (actionMayNavigate(step)) anyMayNavigate = true;
          stepDispatched = true;
          const reply = await dispatchStep(tab, step, signal, operation.origin);
          const miss = targetMiss(reply);
          if (miss !== undefined) {
            stopWith("step_failed", i + 1, miss, "no element matched the target");
            break;
          }
          agentData(reply);
          completedSteps += 1;
        } catch (cause) {
          if (cause instanceof BrowserToolHostError && cause.code === "browser_cancelled") {
            if (completedSteps === 0) throw cause;
            stopWith("cancelled", i + 1, cause);
            break;
          }
          if (
            cause instanceof BrowserToolHostError &&
            (cause.code === "browser_grant_mismatch" || cause.code === "stale_browser_snapshot")
          ) {
            if (completedSteps === 0) throw cause;
            if (tab.ownership !== "agent") {
              stopWith("step_failed", i + 1, "Browser control belongs to the user");
            } else stoppedReason = "navigated";
            break;
          }
          const preDispatchDomainError =
            !signal?.aborted &&
            tab.ownership === "agent" &&
            (fieldOf(cause, "name") === "CdpDomainError" ||
              (cause instanceof BrowserToolHostError &&
                cause.code === "browser_action_failed" &&
                !cause.outcomeUnknown));
          if (!stepDispatched || preDispatchDomainError) {
            stopWith(signal?.aborted ? "cancelled" : "step_failed", i + 1, cause);
          } else {
            stopWith(
              "outcome_unknown",
              i + 1,
              cause,
              tab.ownership !== "agent"
                ? "Browser control belongs to the user"
                : "Browser step outcome is unknown"
            );
          }
          break;
        }
        if (actionMayNavigate(step) && i + 1 < operation.steps.length) {
          const navAlready = () =>
            hasNavigated() || tab.guest?.isLoading?.() || tabOrigin(tab) !== operation.origin;
          if (!navAlready()) {
            try {
              await probeStepNavigation(tab.guest, watcher, signal);
            } catch {
              stopWith("cancelled", i + 2, "Browser request was cancelled");
              break;
            }
          }
          if (navAlready()) {
            stoppedReason = "navigated";
            break;
          }
        }
      }
      const totalSteps = operation.steps.length;
      const result =
        stoppedReason === undefined
          ? `Completed ${completedSteps} of ${totalSteps} steps.\n\nTab: ${tab.id}`
          : `Stopped at step ${failedStep ?? completedSteps + 1} of ${totalSteps} (${stoppedReason}${failedError ? `: ${failedError}` : ""}). Completed ${completedSteps} steps.\n\nTab: ${tab.id}`;
      const preview =
        stoppedReason === undefined
          ? `Completed ${completedSteps} steps`
          : `Stopped after ${completedSteps}/${totalSteps} steps`;
      const baseOutput = {
        result,
        preview,
        data: {
          tab: shownTab(manager, sessionId, tab.id),
          completed_steps: completedSteps,
          total_steps: totalSteps,
          ...(stoppedReason === undefined ? {} : { stopped_reason: stoppedReason }),
          ...(outcomeUnknown ? { outcome_unknown: true } : {}),
          ...(failedStep === undefined ? {} : { failed_step: failedStep }),
          ...(failedError === undefined ? {} : { failed_error: failedError })
        }
      };
      if (operation.after !== undefined && !signal?.aborted && tab.ownership === "agent") {
        const settle =
          anyMayNavigate || watcher.hasNavStarted() || watcher.hasInPageNav()
            ? SETTLE_MODE.auto
            : (operation.after.settle ?? SETTLE_MODE.none);
        return await attachAfterSnapshot(sessionId, tab.id, baseOutput, operation.after, {
          settle,
          isMutation: true,
          watcher,
          signal
        });
      }
      return baseOutput;
    } finally {
      watcher.dispose();
      release();
    }
  };

  /** @param {string} sessionId @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "upload" }>} operation @param {AbortSignal | undefined} signal */
  const uploadFiles = async (sessionId, operation, signal) => {
    /** @type {(() => void) | null} */
    let release = null;
    /** @type {ReturnType<typeof watchNavigation> | null} */
    let watcher = null;
    try {
      let tab;
      let baseOutput;
      let attempted = false;
      try {
        tab = requireSessionTab(manager, sessionId, operation.tabRef);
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
        if (operation.after !== undefined) {
          release = manager.acquireAgentActivity(tab.id, "Uploading file");
          watcher = watchNavigation(tab.guest);
        }
        tab.revision += 1;
        attempted = true;
        const reply = await adapter.execute(
          tab.id,
          "upload",
          [operation.nodeRef, ...operation.files],
          {
            signal,
            timeoutMs: UPLOAD_TIMEOUT_MS
          }
        );
        const miss = targetMiss(reply);
        if (miss !== undefined) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            `Nothing was uploaded: ${cutText(safeDetail(miss, "no file input matched the target"), MISS_DETAIL_LIMIT)} Take a fresh interactive snapshot and target the file input ref.`
          );
        }
        const result = agentData(reply);
        const names = operation.files.map((file) => path.basename(file));
        baseOutput = {
          result: `Put ${names.join(", ")} into the file field. Nothing is submitted until the form is sent; some sites start uploading as soon as a file is chosen.\n\nTab: ${tab.id}`,
          preview: names.length === 1 ? `Uploaded ${names[0]}` : `Uploaded ${names.length} files`,
          data: { tab: shownTab(manager, sessionId, tab.id), files: names, result }
        };
      } catch (cause) {
        if (cause instanceof BrowserToolHostError) throw cause;
        if (attempted) {
          throw new BrowserToolHostError(
            "browser_action_outcome_unknown",
            `The upload was started but Arden couldn't confirm it (${cutText(safeDetail(cause, "no reply"), MISS_DETAIL_LIMIT)}). Take a fresh interactive snapshot to see whether the file is in the field; do not repeat it blindly.`,
            { outcomeUnknown: true }
          );
        }
        throw hostError(cause, "browser_action_failed", "The upload failed; nothing was uploaded.");
      }
      if (operation.after !== undefined) {
        return await attachAfterSnapshot(sessionId, tab.id, baseOutput, operation.after, {
          settle: operation.after.settle ?? SETTLE_MODE.none,
          isMutation: true,
          watcher,
          signal
        });
      }
      return baseOutput;
    } finally {
      watcher?.dispose();
      release?.();
    }
  };

  /** @param {string} sessionId @param {import("./browser-tool-operation.cjs").BrowserOperation} operation @param {AbortSignal | undefined} signal @returns {Promise<{ result: string, preview: string, data?: Record<string, unknown>, observation?: { tabRef: string, revision: number, targets: Record<string, string> } }>} */
  const run = async (sessionId, operation, signal) => {
    if (TAB_BOUND_OPERATIONS.has(operation.type)) {
      const tabRef = "tabRef" in operation ? operation.tabRef : undefined;
      if (tabRef !== undefined) requireSessionTab(manager, sessionId, tabRef);
      manager.noteAgentUse(sessionId, tabRef);
    }
    const startedAt = Date.now();
    const waking = wakeForTool(manager, sessionId, operation);
    if (waking) await waking;
    if (operation.type === OPERATION_TYPE.tabs) return listTabsOutput(sessionId);
    if (
      operation.type === OPERATION_TYPE.act &&
      operation.secret !== undefined &&
      operation.after !== undefined
    ) {
      const tab = requireSessionTab(manager, sessionId, operation.tabRef);
      const release = manager.acquireAgentActivity(tab.id, "Filling field");
      const watcher = watchNavigation(tab.guest);
      try {
        const baseOutput = await secrets.execute(sessionId, operation, signal);
        if (baseOutput === undefined) {
          throw new BrowserToolHostError("invalid_browser_request", "Unknown browser operation");
        }
        return await attachAfterSnapshot(sessionId, tab.id, baseOutput, operation.after, {
          settle: operation.after.settle ?? SETTLE_MODE.none,
          isMutation: true,
          watcher,
          signal
        });
      } finally {
        watcher.dispose();
        release();
      }
    }
    const secretOutput = secrets.execute(sessionId, operation, signal);
    if (secretOutput !== undefined) return secretOutput;
    if (operation.type === OPERATION_TYPE.open)
      return openTab(sessionId, operation, signal, startedAt);
    if (operation.type === OPERATION_TYPE.close) return closeTab(sessionId, operation.tabRef);
    if (operation.type === OPERATION_TYPE.snapshot)
      return takeSnapshot(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.target) {
      if (operation.expectedRevision === undefined) return target(sessionId, operation, signal);
      const staleMsg =
        "The page changed since its interactive snapshot; take a fresh snapshot before inspecting this target";
      const tab = requireSessionTab(manager, sessionId, operation.tabRef);
      const beforeGuest = tab.guest;
      requireRevision(tab, { expectedRevision: operation.expectedRevision }, staleMsg);
      const seen = await target(sessionId, operation, signal);
      const current = requireSessionTab(manager, sessionId, operation.tabRef);
      if (
        current !== tab ||
        current.guest !== beforeGuest ||
        current.revision !== operation.expectedRevision
      ) {
        throw new BrowserToolHostError("stale_browser_snapshot", staleMsg, { retryable: true });
      }
      return seen;
    }
    if (operation.type === OPERATION_TYPE.screenshot)
      return takeScreenshot(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.pointer)
      return pointerAction(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.act && operation.secret === undefined)
      return pageAction(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.steps) return executeSteps(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.upload) return uploadFiles(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.wait) return waitOnTab(sessionId, operation, signal);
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
    const tabRef = "tabRef" in operation ? operation.tabRef : undefined;
    if (typeof tabRef === "string" && busyTabs.has(tabRef)) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "Another browser operation is using this tab",
        { retryable: true }
      );
    }
    if (typeof tabRef === "string") busyTabs.add(tabRef);
    const mutatesPage = MUTATING_OPERATIONS.has(operation.type);
    const executeRun = () =>
      learning.capture(sessionId, operation, () =>
        secrets.redact(sessionId, tabRef, () => run(sessionId, operation, options?.signal))
      );
    try {
      if (raw?.scope !== undefined) manager.applyScope(parseScopeSnapshot(raw.scope));
      const out = mutatesPage ? await clipboardGuard.guard(executeRun) : await executeRun();
      return {
        ...out,
        result: truncateText(out.result, MAX_RESULT_CHARS),
        preview: truncateText(out.preview, MAX_PREVIEW_CHARS).trim() || "Browser result"
      };
    } finally {
      if (typeof tabRef === "string") busyTabs.delete(tabRef);
    }
  };
  return Object.freeze({ execute });
}

module.exports = { createBrowserToolHost };
