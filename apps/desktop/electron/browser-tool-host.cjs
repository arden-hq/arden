const { parseScopeSnapshot } = require("./browser-scope.cjs");
const { BrowserToolHostError, hostError, safeDetail } = require("./browser-tool-errors.cjs");
const { countOf, cutText } = require("./vendor/std.cjs");
const fs = require("node:fs/promises");
const { createBrowserPointer, parsePointerOperation } = require("./browser-pointer.cjs");
const path = require("node:path");
const { fieldOf, errorMessage, isOneOf, isRecord } = require("./unknown.cjs");
const { resolveRoleByShownName, targetArgs, targetMiss } = require("./browser-targets.cjs");

const { captureBrowserScreenshot } = require("./browser-capture.cjs");
const { downloadStartedNote, waitForDownload } = require("./browser-downloads.cjs");
const { wakeForTool } = require("./browser-residency.cjs");
const { openForAgent } = require("./browser-tool-open.cjs");
const { targetAnswerer, targetOperation } = require("./browser-target.cjs");
const { parsePermissionOperation } = require("./browser-permissions.cjs");
const { createSiteSecretTools } = require("./browser-secret-fill.cjs");
const { parseCardFill } = require("./browser-card-fill.cjs");
const {
  ACTIONS,
  OPERATION_TYPES,
  isLoadState,
  isWaitTime,
  passCardTabGate
} = require("./browser-card-gate.cjs");
const { createBrowserLearningCapture } = require("./browser-procedure-learning.cjs");
const {
  agentData,
  boundOutput,
  boundPageData,
  renderAgentData,
  snapshotTargets
} = require("./browser-tool-output.cjs");
const PROFILE_REF = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TAB_REF = /^[A-Za-z0-9_-]{1,128}$/;
const NODE_REF = /^@e[1-9][0-9]*$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_NAME = /^[a-z][a-z0-9_]{0,47}$/;
const MAX_UPLOAD_FILES = 10;
const TARGET_KINDS = new Set(
  /** @type {const} */ (["role", "text", "label", "placeholder", "alt", "title", "testid"])
);
const DIRECTIONS = new Set(/** @type {const} */ (["up", "down", "left", "right"]));
const WAIT_CONDITIONS = new Set(
  /** @type {const} */ (["load", "url", "text", "element", "time", "download"])
);

/** @template T @typedef {T extends ReadonlySet<infer M> ? M : never} MemberOf */
/** @typedef {MemberOf<typeof ACTIONS>} BrowserAction */
/** @typedef {MemberOf<typeof TARGET_KINDS>} TargetKind */
/** @typedef {MemberOf<typeof DIRECTIONS>} ScrollDirection */
/** @typedef {MemberOf<typeof WAIT_CONDITIONS>} WaitCondition */
/**
 * @typedef {{ nodeRef: string, kind?: undefined, value?: undefined, name?: undefined, exact: boolean }
 *   | { nodeRef?: undefined, kind: TargetKind, value: string, name?: string, exact: boolean }} BrowserTarget
 */
/**
 * @typedef {{ type: "act", tabRef: string, profileRef: string, origin: string, expectedRevision: number }
 *   & ({ action: "press", value: string, target?: undefined, values?: undefined, secret?: undefined, card?: undefined }
 *     | { action: "scroll", direction?: ScrollDirection, amount?: number, target?: undefined, value?: string, values?: undefined, secret?: undefined, card?: undefined }
 *     | { action: "fill" | "type", target: BrowserTarget, value: string, values?: undefined, secret?: undefined, card?: undefined }
 *     | { action: "fill", target: Extract<BrowserTarget, { nodeRef: string }>, secret: string, value?: undefined, values?: undefined, card?: undefined }
 *     | { action: "fill", target: Extract<BrowserTarget, { nodeRef: string }>, card: import("./browser-card-fill.cjs").CardFill, value?: undefined, values?: undefined, secret?: undefined }
 *     | { action: "select", target: BrowserTarget, values: string[], value?: string, secret?: undefined, card?: undefined }
 *     | { action: "click" | "dblclick" | "hover" | "focus" | "check" | "uncheck", target: BrowserTarget, value?: string, values?: undefined, secret?: undefined, card?: undefined })} BrowserActOperation
 */
/**
 * @typedef {{ type: "tabs" }
 *   | { type: "open", url: string, disposition: "current", tabRef: string, profileRef: string }
 *   | { type: "open", url: string, disposition: "new", tabRef?: string, profileRef: string }
 *   | { type: "close", tabRef: string }
 *   | { type: "snapshot", tabRef: string, mode: "interactive" | "text", scope?: string, depth?: number, maxChars: number }
 *   | { type: "screenshot", tabRef: string, annotated: boolean }
 *   | { type: "target", tabRef: string, nodeRef: string }
 *   | import("./browser-pointer.cjs").PointerOperation
 *   | BrowserActOperation
 *   | { type: "upload", tabRef: string, profileRef: string, origin: string, expectedRevision: number, nodeRef: string, files: string[] }
 *   | { type: "wait", tabRef: string, condition: Exclude<WaitCondition, "download">, value: string, timeoutMs: number }
 *   | { type: "wait", tabRef: string, condition: "download", value?: undefined, timeoutMs: number }
 *   | { type: "site_secrets", origin: string }
 *   | { type: "card_frame", tabRef: string, shop: string, frame: string }
 *   | ReturnType<typeof parsePermissionOperation>} BrowserOperation
 */
/** @typedef {import("./browser-manager.cjs").BrowserTab} BrowserTab */
/**
 * @typedef {Pick<InstanceType<typeof import("./browser-manager.cjs").BrowserManager>,
 *   "listTabs" | "requireTab" | "navigate" | "selectTab" | "createTab" | "openLocalPage" | "closeTab" | "acquireAgentActivity" | "reportAgentPointer" | "noteAgentUse" | "downloads" | "wake" | "applyScope" | "hasSessionTab">} BrowserToolManager
 */
/** @typedef {Pick<InstanceType<typeof import("./agent-browser-adapter.cjs").AgentBrowserAdapter>, "execute" | "release">} BrowserToolAdapter */
/** @typedef {Pick<ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets>, "names" | "resolve" | "values" | "list">} BrowserSiteSecrets */
/** @typedef {Pick<ReturnType<typeof import("./vault-card-pay.cjs").createCardPayments>, "grantFor" | "resolveCard">} BrowserCardPayments */

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function record(value) {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

/** @typedef {{ min?: number, max?: number, pattern?: RegExp | null }} StringBounds */

/** @param {unknown} value @param {string} name @param {StringBounds} [bounds] @returns {string} */
function string(value, name, { min = 1, max = 50_000, pattern = null } = {}) {
  if (
    typeof value !== "string" ||
    value.length < min ||
    value.length > max ||
    (pattern && !pattern.test(value))
  ) {
    throw new BrowserToolHostError("invalid_browser_request", `Invalid ${name}`);
  }
  return value;
}

/** @param {unknown} value @param {string} name @param {StringBounds} [options] */
function optionalString(value, name, options) {
  return value === undefined ? undefined : string(value, name, options);
}

/** @param {unknown} value @param {string} name @param {number} minimum @param {number} maximum */
function integer(value, name, minimum, maximum) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new BrowserToolHostError("invalid_browser_request", `Invalid ${name}`);
  }
  return value;
}

/** @param {unknown} value @param {string} name */
function boolean(value, name) {
  if (typeof value !== "boolean") {
    throw new BrowserToolHostError("invalid_browser_request", `Invalid ${name}`);
  }
  return value;
}

/** @param {unknown} value */
function exactOrigin(value) {
  const input = string(value, "browser origin", { max: 2_048 });
  try {
    const url = new URL(input);
    if (!new Set(["http:", "https:"]).has(url.protocol) || url.origin !== input) throw new Error();
    return input;
  } catch {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser origin");
  }
}

/** @param {unknown} value @returns {BrowserTarget} */
function parseTarget(value) {
  const input = record(value);
  if (!input) throw new BrowserToolHostError("invalid_browser_request", "Invalid browser target");
  const nodeRef = optionalString(input.nodeRef, "browser node ref", { max: 32, pattern: NODE_REF });
  const kind = optionalString(input.kind, "browser target kind", { max: 32 });
  const targetValue = optionalString(input.value, "browser target value", { max: 1_000 });
  const name = optionalString(input.name, "browser target name", { max: 1_000 });
  const exact = boolean(input.exact, "browser target exact flag");
  const semantic = kind !== undefined || targetValue !== undefined || name !== undefined;
  if (nodeRef !== undefined) {
    if (semantic)
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser target");
    return { nodeRef, exact };
  }
  if (!semantic || (kind !== undefined && !isOneOf(TARGET_KINDS, kind))) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser target");
  }
  if (kind === undefined || targetValue === undefined) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid semantic browser target");
  }
  if (kind !== "role" && name !== undefined) {
    throw new BrowserToolHostError("invalid_browser_request", "Browser target name requires role");
  }
  return {
    kind,
    value: targetValue,
    ...(name === undefined ? {} : { name }),
    exact
  };
}

/** @param {unknown} value @returns {BrowserOperation} */
function parseOperation(value) {
  const input = record(value);
  if (!input || typeof input.type !== "string" || !OPERATION_TYPES.has(input.type)) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser operation");
  }
  if (input.type === "pointer") {
    try {
      return parsePointerOperation(input);
    } catch (cause) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        String(errorMessage(cause) ?? "Invalid pointer request")
      );
    }
  }
  if (input.type === "tabs") return { type: "tabs" };
  if (input.type === "open") {
    const disposition = input.disposition;
    if (disposition !== "current" && disposition !== "new") {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser disposition");
    }
    const tabRef = optionalString(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF });
    if (disposition === "current") {
      if (tabRef === undefined) {
        throw new BrowserToolHostError(
          "invalid_browser_request",
          "Current navigation requires a tab ref"
        );
      }
      return {
        type: "open",
        url: string(input.url, "browser URL", { max: 4_096 }),
        disposition,
        tabRef,
        profileRef: string(input.profileRef, "browser profile ref", {
          max: 64,
          pattern: PROFILE_REF
        })
      };
    }
    return {
      type: "open",
      url: string(input.url, "browser URL", { max: 4_096 }),
      disposition,
      ...(tabRef === undefined ? {} : { tabRef }),
      profileRef: string(input.profileRef, "browser profile ref", { max: 64, pattern: PROFILE_REF })
    };
  }
  if (input.type === "close") {
    return {
      type: "close",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF })
    };
  }
  if (input.type === "snapshot") {
    if (input.mode !== "interactive" && input.mode !== "text") {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser snapshot mode");
    }
    const scope = optionalString(input.scope, "browser snapshot scope", { max: 1_000 });
    const depth =
      input.depth === undefined ? undefined : integer(input.depth, "browser snapshot depth", 0, 20);
    if (input.mode === "text" && (scope !== undefined || depth !== undefined)) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        "Text snapshots do not accept scope or depth"
      );
    }
    return {
      type: "snapshot",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
      mode: input.mode,
      ...(scope === undefined ? {} : { scope }),
      ...(depth === undefined ? {} : { depth }),
      maxChars: integer(input.maxChars, "browser output bound", 1_000, 50_000)
    };
  }
  if (input.type === "target") return targetOperation(input, string, TAB_REF, NODE_REF);
  if (input.type === "screenshot") {
    return {
      type: "screenshot",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
      annotated: boolean(input.annotated, "annotation flag")
    };
  }
  if (input.type === "act") {
    const action = string(input.action, "browser action", { max: 32 });
    if (!isOneOf(ACTIONS, action))
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser action");
    const target = input.target === undefined ? undefined : parseTarget(input.target);
    const valueText = optionalString(input.value, "browser action value", { min: 0, max: 20_000 });
    const secret = optionalString(input.secret, "site secret name", {
      max: 48,
      pattern: SECRET_NAME
    });
    if (
      secret !== undefined &&
      (action !== "fill" ||
        valueText !== undefined ||
        input.values !== undefined ||
        target?.nodeRef === undefined)
    ) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        "A site secret fills one field by its node ref, with no value"
      );
    }
    const card = parseCardFill(input.card, {
      action,
      alone: secret === undefined && valueText === undefined && input.values === undefined,
      nodeRef: target?.nodeRef
    });
    const values = input.values;
    if (
      values !== undefined &&
      (!Array.isArray(values) || values.length < 1 || values.length > 100)
    ) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser select values");
    }
    const parsedValues = values?.map((item) =>
      string(item, "browser select value", { max: 20_000 })
    );
    const direction = optionalString(input.direction, "browser scroll direction", { max: 8 });
    if (direction !== undefined && !isOneOf(DIRECTIONS, direction)) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser scroll direction");
    }
    const amount =
      input.amount === undefined
        ? undefined
        : integer(input.amount, "browser scroll amount", 1, 10_000);
    if (action === "press" || action === "scroll" ? target !== undefined : target === undefined) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        "Invalid target for browser action"
      );
    }
    if (
      target &&
      target.nodeRef === undefined &&
      action !== "click" &&
      action !== "hover" &&
      action !== "fill" &&
      action !== "check"
    ) {
      throw new BrowserToolHostError("invalid_browser_request", "This action requires a node ref");
    }
    if (
      (action === "fill" || action === "type" || action === "press") &&
      valueText === undefined &&
      secret === undefined &&
      card === undefined
    ) {
      throw new BrowserToolHostError("invalid_browser_request", "Browser action value is required");
    }
    if ((action === "select") !== (parsedValues !== undefined)) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser select values");
    }
    if (action !== "scroll" && (direction !== undefined || amount !== undefined)) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        "Scroll options require scroll action"
      );
    }
    return /** @type {BrowserActOperation} */ ({
      type: "act",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
      profileRef: string(input.profileRef, "browser profile ref", {
        max: 64,
        pattern: PROFILE_REF
      }),
      origin: exactOrigin(input.origin),
      expectedRevision: integer(
        input.expectedRevision,
        "browser revision",
        0,
        Number.MAX_SAFE_INTEGER
      ),
      action,
      ...(target === undefined ? {} : { target }),
      ...(valueText === undefined ? {} : { value: valueText }),
      ...(secret === undefined ? {} : { secret }),
      ...(card === undefined ? {} : { card }),
      ...(parsedValues === undefined ? {} : { values: parsedValues }),
      ...(direction === undefined ? {} : { direction }),
      ...(amount === undefined ? {} : { amount })
    });
  }
  if (input.type === "upload") {
    const files = input.files;
    if (!Array.isArray(files) || files.length < 1 || files.length > MAX_UPLOAD_FILES) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid files to upload");
    }
    return {
      type: "upload",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
      profileRef: string(input.profileRef, "browser profile ref", {
        max: 64,
        pattern: PROFILE_REF
      }),
      origin: exactOrigin(input.origin),
      expectedRevision: integer(
        input.expectedRevision,
        "browser revision",
        0,
        Number.MAX_SAFE_INTEGER
      ),
      nodeRef: string(input.nodeRef, "browser node ref", { max: 32, pattern: NODE_REF }),
      files: files.map((file) => {
        const value = string(file, "file to upload", { min: 2, max: 4_096 });
        if (!path.isAbsolute(value)) {
          throw new BrowserToolHostError("invalid_browser_request", "Invalid file to upload");
        }
        return value;
      })
    };
  }
  if (input.type === "wait") {
    const condition = string(input.condition, "browser wait condition", { max: 16 });
    if (!isOneOf(WAIT_CONDITIONS, condition)) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser wait condition");
    }
    const tabRef = string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF });
    const timeoutMs = integer(input.timeoutMs, "browser wait timeout", 100, 60_000);
    if (condition === "download") return { type: "wait", tabRef, condition, timeoutMs };
    const value = string(input.value, "browser wait value", { max: 4_096 });
    // A time that is not a number would be read as a selector by the browser tool.
    if (condition === "time" && !isWaitTime(value)) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        "A wait for a time takes milliseconds as digits"
      );
    }
    if (condition === "load" && !isLoadState(value)) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser load state");
    }
    return { type: "wait", tabRef, condition, value, timeoutMs };
  }
  if (input.type === "permission") return parsePermissionOperation(input);
  if (input.type === "site_secrets")
    return { type: "site_secrets", origin: exactOrigin(input.origin) };
  if (input.type === "card_frame")
    return {
      type: "card_frame",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
      shop: exactOrigin(input.shop),
      frame: exactOrigin(input.frame)
    };
  throw new BrowserToolHostError("invalid_browser_request", "Unknown browser operation");
}

/** @param {unknown} value */
function parseBrowserDaemonRequest(value) {
  const input = record(value);
  if (!input || input.type !== "browser_request") return null;
  try {
    return {
      requestId: string(input.requestId, "browser request id", { max: 128, pattern: REQUEST_ID }),
      sessionId: string(input.sessionId, "browser session id", { max: 128 }),
      scope: parseScopeSnapshot(input.scope),
      operation: parseOperation(input.operation)
    };
  } catch {
    return null;
  }
}

/** @param {unknown} value */
function parseBrowserCancel(value) {
  const input = record(value);
  if (!input || input.type !== "browser_cancel") return null;
  try {
    return {
      requestId: string(input.requestId, "browser request id", { max: 128, pattern: REQUEST_ID })
    };
  } catch {
    return null;
  }
}

/** @param {BrowserTab} tab */
function tabOrigin(tab) {
  try {
    return new URL(tab.guest?.getURL() ?? "").origin;
  } catch {
    return "null";
  }
}

/**
 * @param {Pick<BrowserToolManager, "requireTab" | "hasSessionTab">} manager
 * @param {string} sessionId
 * @param {string} tabRef
 * @param {{ requireAgent?: boolean }} [options]
 */
function requireSessionTab(manager, sessionId, tabRef, { requireAgent = true } = {}) {
  /** @type {BrowserTab} */
  let tab;
  try {
    tab = manager.requireTab(tabRef);
  } catch (cause) {
    throw new BrowserToolHostError(
      "invalid_tab_ref",
      safeDetail(cause, "Browser tab is unavailable")
    );
  }
  if (!manager.hasSessionTab(sessionId, tabRef)) {
    throw new BrowserToolHostError(
      "invalid_tab_ref",
      "Browser tab does not belong to this Session"
    );
  }
  if (requireAgent && tab.ownership !== "agent") {
    throw new BrowserToolHostError("invalid_tab_ref", "Browser control belongs to the user");
  }
  return tab;
}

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

  /** @param {unknown} rawRequest @param {{ signal?: AbortSignal }} [options] */
  const run = async (rawRequest, { signal } = {}) => {
    const raw = record(rawRequest);
    const request = {
      sessionId: string(raw?.sessionId, "browser session id", { max: 128 }),
      operation: parseOperation(raw?.operation)
    };
    const operation = request.operation;
    passCardTabGate(manager, operation);
    if (["open", "act", "pointer", "upload"].includes(operation.type)) {
      const tabRef = "tabRef" in operation ? operation.tabRef : undefined;
      if (tabRef !== undefined) requireSessionTab(manager, request.sessionId, tabRef);
      manager.noteAgentUse(request.sessionId, tabRef);
    }
    const startedAt = Date.now();
    const waking = wakeForTool(manager, request.sessionId, operation);
    if (waking) await waking;

    if (operation.type === "tabs") {
      const tabs = manager.listTabs(request.sessionId);
      const lines = tabs.map(
        (tab) => `${tab.selected ? "*" : "-"} ${tab.tab_ref} — ${tab.title} — ${tab.url}`
      );
      return {
        result: tabs.length === 0 ? "No browser tabs are open." : lines.join("\n"),
        preview: countOf(tabs.length, "browser tab"),
        data: { tabs }
      };
    }

    const secretOutput = secrets.execute(request.sessionId, operation, signal);
    if (secretOutput !== undefined) return secretOutput;

    if (operation.type === "open") {
      try {
        const tab = await openForAgent(manager, {
          sessionId: request.sessionId,
          url: operation.url,
          profileRef: operation.profileRef,
          current:
            operation.disposition === "current"
              ? requireSessionTab(manager, request.sessionId, operation.tabRef)
              : null,
          signal
        });
        const download = manager.downloads?.startedSince(request.sessionId, startedAt);
        return {
          result: `Opened ${tab.url}\nTab: ${tab.tab_ref}\nTitle: ${tab.title}${download ? `\n${downloadStartedNote(download)}` : ""}`,
          preview: `Opened ${tab.title}`,
          data: download ? { tab, download } : { tab }
        };
      } catch (cause) {
        const download = manager.downloads?.startedSince(request.sessionId, startedAt);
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
    }

    if (operation.type === "close") {
      const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
      const guest = tab.guest;
      const url = guest && !guest.isDestroyed() ? guest.getURL() : "";
      adapter.release(tab.id);
      manager.closeTab(tab.id);
      return {
        result: `Closed browser tab ${tab.id}.`,
        preview: "Closed tab",
        data: url ? { tab_ref: tab.id, tab: { url } } : { tab_ref: tab.id }
      };
    }

    if (operation.type === "snapshot") {
      try {
        const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
        const revision = tab.revision;
        const args = operation.mode === "text" ? ["-c"] : ["-i", "-c"];
        if (operation.mode === "interactive" && operation.depth !== undefined) {
          args.push("-d", String(operation.depth));
        }
        if (operation.mode === "interactive" && operation.scope !== undefined) {
          args.push("-s", operation.scope);
        }
        const page = agentData(
          await adapter.execute(tab.id, "snapshot", args, {
            signal,
            timeoutMs: 30_000,
            maxOutputChars: operation.maxChars
          })
        );
        // Scrubbed before it is cut to size (a cut inside a typed value would leave part of it),
        // and before its targets are read, which also reach the model.
        const shown = secrets.scrubPage(tab, page);
        const result = boundPageData(shown, operation.maxChars);
        const current = requireSessionTab(manager, request.sessionId, tab.id);
        if (current !== tab || current.revision !== revision) {
          throw new BrowserToolHostError(
            "stale_browser_snapshot",
            "The page changed while taking the snapshot; take a fresh snapshot before acting",
            { retryable: true }
          );
        }
        const publicTab = manager
          .listTabs(request.sessionId)
          .find((item) => item.tab_ref === tab.id);
        return {
          result: `Read browser tab ${tab.id}.`,
          preview: operation.mode === "text" ? "Read page" : "Browser snapshot",
          data: { tab: publicTab, origin: tabOrigin(tab), snapshot: result },
          ...(operation.mode === "interactive"
            ? { observation: { tabRef: tab.id, revision, targets: snapshotTargets(shown) } }
            : {})
        };
      } catch (cause) {
        throw hostError(cause, "browser_snapshot_failed", "Browser snapshot failed", {
          retryable: true
        });
      }
    }

    if (operation.type === "target") return target(request.sessionId, operation, signal);

    if (operation.type === "screenshot") {
      try {
        const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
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

    if (operation.type === "pointer") {
      const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
      if (tab.profileId !== operation.profileRef || tabOrigin(tab) !== operation.origin)
        throw new BrowserToolHostError(
          "browser_grant_mismatch",
          "Browser profile or origin changed"
        );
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

    if (
      operation.type === "act" &&
      operation.secret === undefined &&
      operation.card === undefined
    ) {
      let attempted = false;
      let attemptedTab = null;
      try {
        const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
        const origin = tabOrigin(tab);
        if (tab.profileId !== operation.profileRef || origin !== operation.origin) {
          throw new BrowserToolHostError(
            "browser_grant_mismatch",
            "The approved browser profile or origin no longer matches this tab; inspect it again"
          );
        }
        if (tab.revision !== operation.expectedRevision) {
          throw new BrowserToolHostError(
            "stale_browser_snapshot",
            "The page changed since its interactive snapshot; take a fresh snapshot before acting",
            { retryable: true }
          );
        }
        await secrets.refuseTypedSecret(request.sessionId, tab, operation);
        /** @param {BrowserTarget | undefined} target */
        const dispatch = async (target) => {
          if (operation.action === "press") {
            return adapter.execute(tab.id, "press", [operation.value], {
              signal,
              timeoutMs: 30_000
            });
          }
          if (operation.action === "scroll") {
            const args = [operation.direction ?? "down", String(operation.amount ?? 500)];
            return adapter.execute(tab.id, "scroll", args, { signal, timeoutMs: 30_000 });
          }
          if (target === undefined) throw new Error("Browser action has no target");
          // Typing into a field a person never clicked leaves pages that gate on
          // a real focus/blur pair — Ashby, most React form kits — holding a
          // value they never validated.
          if ((operation.action === "fill" || operation.action === "type") && target.nodeRef) {
            const click = targetArgs(target, "click");
            await adapter
              .execute(tab.id, click.command, click.args, { signal, timeoutMs: 10_000 })
              .catch(() => undefined);
          }
          const selected = operation.action === "select" ? operation.values : [];
          const values =
            operation.action === "fill" || operation.action === "type"
              ? [operation.value]
              : selected;
          const { command, args } = targetArgs(target, operation.action, values);
          return adapter.execute(tab.id, command, args, { signal, timeoutMs: 30_000 });
        };
        tab.revision += 1;
        attempted = true;
        attemptedTab = tab;
        let reply = await dispatch(operation.target);
        // A role name copied from the snapshot can miss: agent-browser's tree
        // drops whitespace the accessible name keeps (it prints "built*" for
        // Ashby's "built *"). The miss reached nothing, so find the one node
        // whose name reads the same as the snapshot printed it and act on it.
        if (targetMiss(reply) !== undefined && operation.target?.kind === "role") {
          const nodeRef = await resolveRoleByShownName(adapter, tab.id, operation.target, signal);
          if (nodeRef !== undefined) reply = await dispatch({ nodeRef, exact: true });
        }
        const miss = targetMiss(reply);
        if (miss !== undefined) {
          throw new BrowserToolHostError(
            "browser_action_failed",
            `Nothing on the page was changed: ${cutText(safeDetail(miss, "no element matched the target"), 600)} Take a fresh interactive snapshot and target the element by its node_ref.`
          );
        }
        const result = agentData(reply);
        const current = manager.listTabs(request.sessionId).find((item) => item.tab_ref === tab.id);
        return {
          result: `${renderAgentData(result)}\n\nTab: ${tab.id}`,
          preview: `Browser ${operation.action}`,
          data: { tab: current, result }
        };
      } catch (cause) {
        if (cause instanceof BrowserToolHostError) throw cause;
        if (attempted && attemptedTab) {
          throw new BrowserToolHostError(
            "browser_action_outcome_unknown",
            `The browser action was dispatched but its outcome is unknown (${cutText(safeDetail(cause, "no reply"), 600)}). Take a fresh interactive snapshot; do not repeat it blindly.`,
            { outcomeUnknown: true }
          );
        }
        throw hostError(cause, "browser_action_failed", "Browser action failed");
      }
    }

    if (operation.type === "upload") {
      let attempted = false;
      try {
        const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
        if (tab.profileId !== operation.profileRef || tabOrigin(tab) !== operation.origin) {
          throw new BrowserToolHostError(
            "browser_grant_mismatch",
            "The approved browser profile or site no longer matches this tab, so nothing was uploaded. Take a fresh snapshot and ask again."
          );
        }
        if (tab.revision !== operation.expectedRevision) {
          throw new BrowserToolHostError(
            "stale_browser_snapshot",
            "The page changed since its interactive snapshot, so nothing was uploaded. Take a fresh snapshot and ask again.",
            { retryable: true }
          );
        }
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
            timeoutMs: 60_000
          })
        );
        const names = operation.files.map((file) => path.basename(file));
        const current = manager.listTabs(request.sessionId).find((item) => item.tab_ref === tab.id);
        return {
          result: `Put ${names.join(", ")} into the file field. Nothing is submitted until the form is sent; some sites start uploading as soon as a file is chosen.\n\nTab: ${tab.id}`,
          preview: names.length === 1 ? `Uploaded ${names[0]}` : `Uploaded ${names.length} files`,
          data: { tab: current, files: names, result }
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

    if (operation.type === "wait" && operation.condition === "download") {
      const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
      return waitForDownload(
        manager.downloads,
        tab.sessionId ?? tab.lastAgentSessionId ?? request.sessionId,
        operation,
        signal
      );
    }

    if (operation.type === "wait") {
      try {
        const tab = requireSessionTab(manager, request.sessionId, operation.tabRef);
        /** @type {string[]} */
        let args;
        if (operation.condition === "time") args = [operation.value];
        else if (operation.condition === "text") args = ["--text", operation.value];
        else if (operation.condition === "url") args = ["--url", operation.value];
        else if (operation.condition === "load") args = ["--load", operation.value];
        else args = [operation.value];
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
    }

    throw new BrowserToolHostError("invalid_browser_request", "Unknown browser operation");
  };

  /** @type {Set<string>} */
  const busyTabs = new Set();
  /** @param {unknown} rawRequest @param {{ signal?: AbortSignal }} [options] */
  const execute = async (rawRequest, options) => {
    const raw = record(rawRequest);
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

module.exports = {
  createBrowserToolHost,
  parseBrowserCancel,
  parseBrowserDaemonRequest
};
