const { isOneOf, fieldOf, errorMessage } = require("./unknown.cjs");
const { cutText } = require("./vendor/std.cjs");
const { ERROR_NAME } = require("./error-name-values.cjs");
/** @template T @typedef {T extends ReadonlySet<infer M> ? M : never} MemberOf */
/** @typedef {MemberOf<typeof ERROR_CODES>} BrowserErrorCode */
const ERROR_CODES = new Set(
  /** @type {const} */ ([
    "browser_unavailable",
    "invalid_browser_request",
    "invalid_tab_ref",
    "browser_navigation_failed",
    "browser_snapshot_failed",
    "browser_screenshot_failed",
    "browser_snapshot_required",
    "stale_browser_snapshot",
    "stale_browser_scope",
    "browser_grant_mismatch",
    "browser_action_outcome_unknown",
    "browser_action_failed",
    "browser_wait_failed",
    "browser_cancelled",
    "browser_internal_error"
  ])
);
class BrowserToolHostError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ retryable?: boolean, outcomeUnknown?: boolean }} [options]
   */
  constructor(code, message, { retryable = false, outcomeUnknown = false } = {}) {
    super(message);
    this.name = "BrowserToolHostError";
    /** @type {BrowserErrorCode} */
    this.code = isOneOf(ERROR_CODES, code) ? code : "browser_internal_error";
    this.retryable = Boolean(retryable);
    this.outcomeUnknown = Boolean(outcomeUnknown);
  }
}

/** @param {unknown} cause @param {string} fallback */
function safeDetail(cause, fallback) {
  const value = String(errorMessage(cause) ?? fallback)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\/(?:Users|private|var\/folders|tmp)\/[^\s:'\"]+/g, "[local path]")
    .replace(/\s+/g, " ")
    .trim();
  return cutText(value, 2_000) || fallback;
}

/**
 * @param {unknown} cause
 * @param {BrowserErrorCode} code
 * @param {string} fallback
 * @param {{ retryable?: boolean, outcomeUnknown?: boolean }} [options]
 */
function hostError(cause, code, fallback, options = {}) {
  if (cause instanceof BrowserToolHostError) return cause;
  if (fieldOf(cause, "name") === ERROR_NAME.abortError) {
    return new BrowserToolHostError("browser_cancelled", "Browser request was cancelled", {
      retryable: true
    });
  }
  return new BrowserToolHostError(code, safeDetail(cause, fallback), options);
}

/**
 * @param {unknown} cause
 * @param {unknown} code
 */
function browserToolHostError(cause, code) {
  if (isOneOf(ERROR_CODES, code)) {
    return new BrowserToolHostError(code, safeDetail(cause, "Browser request failed"), {
      retryable: fieldOf(cause, "retryable") === true,
      outcomeUnknown: fieldOf(cause, "outcomeUnknown") === true
    });
  }
  return new BrowserToolHostError(
    "browser_internal_error",
    "Arden Desktop browser request failed",
    { retryable: true }
  );
}

/** @param {unknown} cause */
function browserErrorPayload(cause) {
  const code = fieldOf(cause, "code");
  const error = cause instanceof BrowserToolHostError ? cause : browserToolHostError(cause, code);
  return {
    code: error.code,
    message: safeDetail(error, "Arden Desktop browser request failed"),
    retryable: error.retryable,
    outcomeUnknown: error.outcomeUnknown
  };
}

module.exports = { BrowserToolHostError, browserErrorPayload, hostError, safeDetail };
