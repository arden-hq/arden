const { parseScopeSnapshot } = require("./browser-scope.cjs");
const { BrowserToolHostError } = require("./browser-tool-errors.cjs");
const { parsePointerOperation } = require("./browser-pointer.cjs");
const { errorMessage, isOneOf } = require("./unknown.cjs");
const { targetOperation } = require("./browser-target.cjs");
const { parsePermissionOperation } = require("./browser-permissions.ts");
const { parseCardCheckout } = require("./browser-card-fill.cjs");
const {
  NODE_REF,
  REQUEST_ID,
  SETTLE_MODE,
  SNAPSHOT_MODE,
  TAB_REF,
  PROFILE_REF,
  boolean,
  exactOrigin,
  integer,
  optionalBoolean,
  optionalString,
  parseAfterSnapshot,
  record,
  string
} = require("./browser-tool-fields.cjs");
const {
  parseActOperation,
  parseStepsOperation,
  parseUploadOperation,
  writeTarget
} = require("./browser-tool-act-request.cjs");

const OPERATION_TYPE = Object.freeze({
  tabs: "tabs",
  open: "open",
  close: "close",
  snapshot: "snapshot",
  screenshot: "screenshot",
  target: "target",
  pointer: "pointer",
  act: "act",
  steps: "steps",
  upload: "upload",
  wait: "wait",
  permission: "permission",
  siteSecrets: "site_secrets",
  cardCheckout: "card_checkout",
  cardFrame: "card_frame"
});
const DAEMON_MESSAGE = Object.freeze({ request: "browser_request", cancel: "browser_cancel" });
const DISPOSITION = Object.freeze({ current: "current", new: "new" });
const WAIT_CONDITION = Object.freeze({
  load: "load",
  url: "url",
  text: "text",
  element: "element",
  time: "time",
  download: "download"
});
const WAIT_CONDITIONS = new Set(Object.values(WAIT_CONDITION));

/** @typedef {import("./browser-tool-fields.cjs").AfterSnapshot} AfterSnapshot */
/** @typedef {import("./browser-tool-act-request.cjs").BrowserTarget} BrowserTarget */
/** @typedef {import("./browser-tool-act-request.cjs").BrowserActOperation} BrowserActOperation */
/** @typedef {import("./browser-tool-act-request.cjs").BrowserStepsOperation} BrowserStepsOperation */
/** @typedef {import("./browser-tool-act-request.cjs").BrowserUploadOperation} BrowserUploadOperation */
/** @template T @typedef {T extends ReadonlySet<infer M> ? M : never} MemberOf */
/** @typedef {MemberOf<typeof WAIT_CONDITIONS>} WaitCondition */
/**
 * @typedef {{ type: "tabs" }
 *   | { type: "open", url: string, disposition: "current", tabRef: string, profileRef: string, after?: AfterSnapshot, captureLearning?: boolean }
 *   | { type: "open", url: string, disposition: "new", tabRef?: string, profileRef: string, after?: AfterSnapshot, captureLearning?: boolean }
 *   | { type: "close", tabRef: string }
 *   | { type: "snapshot", tabRef: string, mode: "interactive" | "text", scope?: string, depth?: number, maxChars: number, captureLearning?: boolean }
 *   | { type: "screenshot", tabRef: string, annotated: boolean }
 *   | { type: "target", tabRef: string, nodeRef: string, expectedRevision?: number }
 *   | import("./browser-pointer.cjs").PointerOperation
 *   | BrowserActOperation
 *   | BrowserStepsOperation
 *   | BrowserUploadOperation
 *   | { type: "wait", tabRef: string, condition: Exclude<WaitCondition, "download">, value: string, timeoutMs: number, after?: AfterSnapshot, captureLearning?: boolean }
 *   | { type: "wait", tabRef: string, condition: "download", value?: undefined, timeoutMs: number, captureLearning?: boolean }
 *   | { type: "site_secrets", origin: string }
 *   | { type: "card_frame", tabRef: string, shop: string, frame: string }
 *   | import("./browser-card-fill.cjs").CardCheckout
 *   | ReturnType<typeof parsePermissionOperation>} BrowserOperation
 */
/** @param {unknown} value @returns {BrowserOperation} */
function parseOperation(value) {
  const input = record(value);
  if (!input || typeof input.type !== "string") {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser operation");
  }
  if (input.type === OPERATION_TYPE.pointer) {
    try {
      return parsePointerOperation(input);
    } catch (cause) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        String(errorMessage(cause) ?? "Invalid pointer request")
      );
    }
  }
  if (input.type === OPERATION_TYPE.tabs) return { type: "tabs" };
  if (input.type === OPERATION_TYPE.open) {
    const disposition = input.disposition;
    if (disposition !== DISPOSITION.current && disposition !== DISPOSITION.new) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser disposition");
    }
    const tabRef = optionalString(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF });
    const after = parseAfterSnapshot(input.after);
    const captureLearning = optionalBoolean(input.captureLearning, "capture learning flag");
    if (disposition === DISPOSITION.current) {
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
        }),
        ...(after === undefined ? {} : { after }),
        ...(captureLearning === undefined ? {} : { captureLearning })
      };
    }
    return {
      type: "open",
      url: string(input.url, "browser URL", { max: 4_096 }),
      disposition,
      ...(tabRef === undefined ? {} : { tabRef }),
      profileRef: string(input.profileRef, "browser profile ref", {
        max: 64,
        pattern: PROFILE_REF
      }),
      ...(after === undefined ? {} : { after }),
      ...(captureLearning === undefined ? {} : { captureLearning })
    };
  }
  if (input.type === OPERATION_TYPE.close) {
    return {
      type: "close",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF })
    };
  }
  if (input.type === OPERATION_TYPE.snapshot) {
    if (input.mode !== SNAPSHOT_MODE.interactive && input.mode !== SNAPSHOT_MODE.text) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser snapshot mode");
    }
    const scope = optionalString(input.scope, "browser snapshot scope", { max: 1_000 });
    const depth =
      input.depth === undefined ? undefined : integer(input.depth, "browser snapshot depth", 0, 20);
    if (input.mode === SNAPSHOT_MODE.text && (scope !== undefined || depth !== undefined)) {
      throw new BrowserToolHostError(
        "invalid_browser_request",
        "Text snapshots do not accept scope or depth"
      );
    }
    const captureLearning = optionalBoolean(input.captureLearning, "capture learning flag");
    return {
      type: "snapshot",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
      mode: input.mode,
      ...(scope === undefined ? {} : { scope }),
      ...(depth === undefined ? {} : { depth }),
      maxChars: integer(input.maxChars, "browser output bound", 1_000, 50_000),
      ...(captureLearning === undefined ? {} : { captureLearning })
    };
  }
  if (input.type === OPERATION_TYPE.target) {
    const parsed = targetOperation(input, string, TAB_REF, NODE_REF);
    const expectedRevision =
      input.expectedRevision === undefined
        ? undefined
        : integer(input.expectedRevision, "browser revision", 0, Number.MAX_SAFE_INTEGER);
    return {
      ...parsed,
      ...(expectedRevision === undefined ? {} : { expectedRevision })
    };
  }
  if (input.type === OPERATION_TYPE.screenshot) {
    return {
      type: "screenshot",
      tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
      annotated: boolean(input.annotated, "annotation flag")
    };
  }
  if (input.type === OPERATION_TYPE.act) return parseActOperation(input);
  if (input.type === OPERATION_TYPE.steps) return parseStepsOperation(input);
  if (input.type === OPERATION_TYPE.upload) return parseUploadOperation(input);
  if (input.type === OPERATION_TYPE.wait) {
    const condition = string(input.condition, "browser wait condition", { max: 16 });
    if (!isOneOf(WAIT_CONDITIONS, condition)) {
      throw new BrowserToolHostError("invalid_browser_request", "Invalid browser wait condition");
    }
    const tabRef = string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF });
    const timeoutMs = integer(input.timeoutMs, "browser wait timeout", 100, 60_000);
    const captureLearning = optionalBoolean(input.captureLearning, "capture learning flag");
    if (condition === WAIT_CONDITION.download) {
      if (input.after !== undefined) {
        throw new BrowserToolHostError(
          "invalid_browser_request",
          "Download wait does not accept after snapshot"
        );
      }
      return {
        type: "wait",
        tabRef,
        condition,
        timeoutMs,
        ...(captureLearning === undefined ? {} : { captureLearning })
      };
    }
    const after = parseAfterSnapshot(input.after);
    return {
      type: "wait",
      tabRef,
      condition,
      value: string(input.value, "browser wait value", { max: 4_096 }),
      timeoutMs,
      ...(after === undefined ? {} : { after }),
      ...(captureLearning === undefined ? {} : { captureLearning })
    };
  }
  if (input.type === OPERATION_TYPE.permission) return parsePermissionOperation(input);
  if (input.type === OPERATION_TYPE.siteSecrets)
    return { type: "site_secrets", origin: exactOrigin(input.origin) };
  if (input.type === OPERATION_TYPE.cardCheckout)
    return parseCardCheckout(input, writeTarget(input));
  if (input.type === OPERATION_TYPE.cardFrame)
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
  if (!input || input.type !== DAEMON_MESSAGE.request) return null;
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
  if (!input || input.type !== DAEMON_MESSAGE.cancel) return null;
  try {
    return {
      requestId: string(input.requestId, "browser request id", { max: 128, pattern: REQUEST_ID })
    };
  } catch {
    return null;
  }
}

module.exports = {
  DISPOSITION,
  OPERATION_TYPE,
  SETTLE_MODE,
  SNAPSHOT_MODE,
  WAIT_CONDITION,
  parseBrowserCancel,
  parseBrowserDaemonRequest,
  parseOperation
};
