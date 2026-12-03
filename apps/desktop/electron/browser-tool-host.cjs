const fs = require("node:fs/promises");
const path = require("node:path");
const { captureBrowserScreenshot } = require("./browser-capture.cjs");
const { refuseHandedOver } = require("./browser-card-gate.cjs");
const { createClipboardGuard } = require("./browser-clipboard-guard.cjs");
const { downloadStartedNote, waitForDownload } = require("./browser-downloads.ts");
const { answerForAgent } = require("./browser-permissions.ts");
const { createBrowserPointer } = require("./browser-pointer.cjs");
const { wakeForTool } = require("./browser-residency.ts");
const { parseScopeSnapshot } = require("./browser-scope.cjs");
const { createSiteSecretTools } = require("./browser-secret-fill.cjs");
const { targetAnswerer } = require("./browser-target.cjs");
const { resolveRoleByShownName, targetArgs, targetMiss } = require("./browser-targets.cjs");
const { ACTION, TARGET_KIND } = require("./browser-tool-act-request.cjs");
const { BrowserToolHostError, hostError, safeDetail } = require("./browser-tool-errors.cjs");
const { record, string } = require("./browser-tool-fields.cjs");
const {
  DISPOSITION,
  OPERATION_TYPE,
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
const { fieldOf, isOneOf, isRecord } = require("./unknown.cjs");
const { countOf, cutText } = require("./vendor/std.cjs");

const LEARNING_OPERATIONS = new Set([
  OPERATION_TYPE.open,
  OPERATION_TYPE.snapshot,
  OPERATION_TYPE.act,
  OPERATION_TYPE.wait
]);
const LEARNING_WORLD = 7_312;
const LEARNING_INSPECT = `(() => {
  const credentials = new Set(["current-password", "new-password", "one-time-code"]);
  const safe = root => {
    for (const el of root.querySelectorAll("*")) {
      if (el.localName === "input" && el.type === "password") return false;
      const tokens = (el.getAttribute("autocomplete") || "").toLowerCase().split(/\\s+/);
      if (tokens.some(t => credentials.has(t) || t.startsWith("cc-"))) return false;
      if (el.shadowRoot && !safe(el.shadowRoot)) return false;
    }
    return true;
  };
  try { return safe(document); } catch { return null; }
})()`;

/** @param {{ requireTab: (tabRef: string) => import("./browser-tab.cjs").BrowserTab, hasSessionTab: (sessionId: string, tabRef: string) => boolean }} manager */
function createBrowserLearningCapture(manager) {
  /** @type {WeakSet<import("electron").WebContents>} */
  const watched = new WeakSet();
  /** @type {WeakSet<import("electron").WebContents>} */
  const sensitive = new WeakSet();
  /** @param {import("electron").WebContents} guest @returns {Promise<"safe" | "sensitive" | "unknown">} */
  const lookAt = async (guest) => {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    return Promise.race([
      Promise.allSettled(
        guest.mainFrame.framesInSubtree.map((frame) =>
          frame === guest.mainFrame
            ? guest.executeJavaScriptInIsolatedWorld(LEARNING_WORLD, [{ code: LEARNING_INSPECT }])
            : frame.executeJavaScript(LEARNING_INSPECT)
        )
      ).then((settled) => {
        const verdicts = settled.map((r) => (r.status === "fulfilled" ? r.value : undefined));
        if (verdicts.some((v) => v === false)) return /** @type {const} */ ("sensitive");
        return verdicts.every((v) => v === true)
          ? /** @type {const} */ ("safe")
          : /** @type {const} */ ("unknown");
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("unknown"), 500);
      })
    ]).finally(() => clearTimeout(timer));
  };
  /** @param {unknown} sessionId @param {unknown} tabRef @returns {Promise<"safe" | "sensitive" | "unknown">} */
  const pageState = async (sessionId, tabRef) => {
    if (typeof sessionId !== "string" || typeof tabRef !== "string") return "unknown";
    try {
      const tab = manager.requireTab(tabRef);
      if (!manager.hasSessionTab(sessionId, tabRef) || !tab.guest || tab.guest.isDestroyed())
        return "unknown";
      const guest = tab.guest;
      if (!watched.has(guest)) {
        watched.add(guest);
        guest.on("did-navigate", () => sensitive.delete(guest));
      }
      if (sensitive.has(guest)) return "sensitive";
      let state = await lookAt(guest);
      if (state === "unknown") {
        if (guest.isLoading()) {
          await new Promise((resolve) => {
            const done = () => {
              clearTimeout(timer);
              guest.off("did-stop-loading", done);
              resolve(undefined);
            };
            const timer = setTimeout(done, 1_500);
            guest.once("did-stop-loading", done);
          });
        }
        state = await lookAt(guest);
      }
      if (state === "sensitive") sensitive.add(guest);
      return state;
    } catch {
      return "unknown";
    }
  };
  /** @template {{ data?: Record<string, unknown> }} T @param {unknown} sessionId @param {Record<string, unknown> | null} operation @param {() => Promise<T>} run @returns {Promise<T>} */
  const capture = async (sessionId, operation, run) => {
    if (!operation || !isOneOf(LEARNING_OPERATIONS, String(operation.type))) return run();
    const before =
      operation.type === OPERATION_TYPE.open && operation.disposition === DISPOSITION.new
        ? "safe"
        : await pageState(sessionId, operation.tabRef);
    const output = await run();
    const tab = isRecord(output.data?.tab) ? output.data.tab : null;
    const after = await pageState(sessionId, tab?.tab_ref ?? operation.tabRef);
    const acts = operation.type === OPERATION_TYPE.act;
    const secret = operation.secret !== undefined;
    let procedure_learning;
    if (secret || before === "sensitive" || after === "sensitive")
      procedure_learning = { eligible: false };
    else if (before === "safe" && after === "safe") procedure_learning = { eligible: true };
    else if (acts && before !== "safe") procedure_learning = { eligible: false };
    else procedure_learning = { eligible: false, withheld: true };
    return { ...output, data: { ...output.data, procedure_learning } };
  };
  return { capture };
}

const SESSION_ID_MAX = 128;
const MAX_RESULT_CHARS = 50_000;
const MAX_PREVIEW_CHARS = 500;
const SNAPSHOT_TIMEOUT_MS = 30_000;
const ACT_TIMEOUT_MS = 30_000;
const FOCUS_CLICK_TIMEOUT_MS = 10_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const MISS_DETAIL_LIMIT = 600;
/** @type {Set<string>} */
const TAB_BOUND_OPERATIONS = new Set([
  OPERATION_TYPE.open,
  OPERATION_TYPE.act,
  OPERATION_TYPE.pointer,
  OPERATION_TYPE.upload
]);

/**
 * @typedef {Pick<import("./browser-manager.ts").BrowserManager,
 *   "listTabs" | "requireTab" | "navigate" | "selectTab" | "createTab" | "openLocalPage" | "closeTab" | "acquireAgentActivity" | "reportAgentPointer" | "noteAgentUse" | "downloads" | "wake" | "applyScope" | "hasSessionTab" | "permissions">} BrowserToolManager
 * @typedef {Pick<InstanceType<typeof import("./browser-cdp-adapter.ts").DirectCdpAdapter>, "execute" | "release" | "endSession">} BrowserToolAdapter
 * @typedef {Pick<ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets>, "names" | "resolve" | "values" | "list">} BrowserSiteSecrets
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

  /**
   * @param {string} sessionId
   * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "open" }>} operation
   * @param {AbortSignal | undefined} signal
   * @param {number} startedAt
   */
  const openTab = async (sessionId, operation, signal, startedAt) => {
    try {
      const current =
        operation.disposition === DISPOSITION.current
          ? requireSessionTab(manager, sessionId, operation.tabRef)
          : null;
      let tab;
      if (current) {
        const release = manager.acquireAgentActivity(current.id, "Opening page");
        try {
          tab = await manager.navigate(current.id, operation.url, { signal });
          manager.selectTab(current.id);
        } finally {
          release();
        }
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
      return {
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

  /**
   * @param {string} sessionId
   * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "snapshot" }>} operation
   * @param {AbortSignal | undefined} signal
   */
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
      throw hostError(cause, "browser_snapshot_failed", "Browser snapshot failed", {
        retryable: true
      });
    }
  };

  /**
   * @param {string} sessionId
   * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "screenshot" }>} operation
   * @param {AbortSignal | undefined} signal
   */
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

  /**
   * @param {string} sessionId
   * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "wait" }>} operation
   * @param {AbortSignal | undefined} signal
   */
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
    try {
      const tab = requireSessionTab(manager, sessionId, operation.tabRef);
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
        await adapter.execute(tab.id, "wait", args, { signal, timeoutMs: operation.timeoutMs })
      );
      return {
        result: renderAgentData(result),
        preview: "Browser ready",
        data: { tab_ref: tab.id, result }
      };
    } catch (cause) {
      throw hostError(cause, "browser_wait_failed", "Browser wait failed", { retryable: true });
    }
  };

  /**
   * @param {string} sessionId
   * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "pointer" }>} operation
   * @param {AbortSignal | undefined} signal
   */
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

  /**
   * @param {string} sessionId
   * @param {import("./browser-tool-act-request.cjs").BrowserPageAction} operation
   * @param {AbortSignal | undefined} signal
   */
  const pageAction = async (sessionId, operation, signal) => {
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
      /** @param {import("./browser-tool-act-request.cjs").BrowserTarget | undefined} actTarget */
      const dispatch = async (actTarget) => {
        if (operation.action === ACTION.press) {
          return adapter.execute(tab.id, "press", [operation.value], {
            signal,
            timeoutMs: ACT_TIMEOUT_MS
          });
        }
        if (operation.action === ACTION.scroll) {
          return adapter.execute(
            tab.id,
            "scroll",
            [operation.direction ?? "down", String(operation.amount ?? 500)],
            { signal, timeoutMs: ACT_TIMEOUT_MS }
          );
        }
        if (actTarget === undefined) throw new Error("Browser action has no target");
        if (
          (operation.action === ACTION.fill || operation.action === ACTION.type) &&
          actTarget.nodeRef
        ) {
          const click = targetArgs(actTarget, "click");
          await adapter
            .execute(tab.id, click.command, click.args, {
              signal,
              timeoutMs: FOCUS_CLICK_TIMEOUT_MS
            })
            .catch(() => undefined);
        }
        const selected = operation.action === ACTION.select ? operation.values : [];
        const values =
          operation.action === ACTION.fill || operation.action === ACTION.type
            ? [operation.value]
            : selected;
        const { command, args } = targetArgs(actTarget, operation.action, values);
        return adapter.execute(tab.id, command, args, { signal, timeoutMs: ACT_TIMEOUT_MS });
      };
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
  };

  /**
   * @param {string} sessionId
   * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "upload" }>} operation
   * @param {AbortSignal | undefined} signal
   */
  const uploadFiles = async (sessionId, operation, signal) => {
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
      return {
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
  };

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
    if (operation.type === OPERATION_TYPE.tabs) return listTabsOutput(sessionId);
    const secretOutput = secrets.execute(sessionId, operation, signal);
    if (secretOutput !== undefined) return secretOutput;
    if (operation.type === OPERATION_TYPE.open)
      return openTab(sessionId, operation, signal, startedAt);
    if (operation.type === OPERATION_TYPE.close) return closeTab(sessionId, operation.tabRef);
    if (operation.type === OPERATION_TYPE.snapshot)
      return takeSnapshot(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.target) return target(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.screenshot)
      return takeScreenshot(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.pointer)
      return pointerAction(sessionId, operation, signal);
    if (operation.type === OPERATION_TYPE.act && operation.secret === undefined)
      return pageAction(sessionId, operation, signal);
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
    const tabRef = record(raw?.operation)?.tabRef;
    if (typeof tabRef === "string" && busyTabs.has(tabRef)) {
      throw new BrowserToolHostError(
        "browser_action_failed",
        "Another browser operation is using this tab",
        { retryable: true }
      );
    }
    if (typeof tabRef === "string") busyTabs.add(tabRef);
    const mutatesPage =
      operation.type === OPERATION_TYPE.act ||
      operation.type === OPERATION_TYPE.pointer ||
      operation.type === OPERATION_TYPE.upload ||
      operation.type === OPERATION_TYPE.cardCheckout;
    const executeRun = () =>
      learning.capture(raw?.sessionId, record(raw?.operation), () =>
        secrets.redact(raw?.sessionId, tabRef, () => run(rawRequest, options))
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
