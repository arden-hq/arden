const path = require("node:path");
const { BrowserToolHostError } = require("./browser-tool-errors.cjs");
const { isOneOf } = require("./unknown.cjs");
const {
  NODE_REF,
  PROFILE_REF,
  SECRET_NAME,
  TAB_REF,
  boolean,
  exactOrigin,
  integer,
  optionalBoolean,
  optionalString,
  parseAfterSnapshot,
  record,
  string
} = require("./browser-tool-fields.cjs");

const MAX_UPLOAD_FILES = 10;
const MAX_BATCH_STEPS = 20;
const ACTION = Object.freeze({
  click: "click",
  dblclick: "dblclick",
  hover: "hover",
  focus: "focus",
  fill: "fill",
  type: "type",
  press: "press",
  select: "select",
  check: "check",
  uncheck: "uncheck",
  scroll: "scroll"
});
const TARGET_KIND = Object.freeze({
  role: "role",
  text: "text",
  label: "label",
  placeholder: "placeholder",
  alt: "alt",
  title: "title",
  testid: "testid"
});
const DIRECTION = Object.freeze({ up: "up", down: "down", left: "left", right: "right" });
const ACTIONS = new Set(Object.values(ACTION));
const TARGET_KINDS = new Set(Object.values(TARGET_KIND));
const DIRECTIONS = new Set(Object.values(DIRECTION));

/** @template T @typedef {T extends ReadonlySet<infer M> ? M : never} MemberOf */
/** @typedef {MemberOf<typeof ACTIONS>} BrowserAction */
/** @typedef {MemberOf<typeof TARGET_KINDS>} TargetKind */
/** @typedef {MemberOf<typeof DIRECTIONS>} ScrollDirection */
/**
 * @typedef {{ nodeRef: string, kind?: undefined, value?: undefined, name?: undefined, exact: boolean }
 *   | { nodeRef?: undefined, kind: TargetKind, value: string, name?: string, exact: boolean }} BrowserTarget
 */
/** @typedef {{ nodeRef: string, exact: boolean }} UsernameTarget */
/** @typedef {import("./browser-tool-fields.cjs").AfterSnapshot} AfterSnapshot */
/** @typedef {Exclude<BrowserActOperation, { secret: string }>} BrowserPageAction */
/** @typedef {{ type: "upload", tabRef: string, profileRef: string, origin: string, expectedRevision: number, nodeRef: string, files: string[], after?: AfterSnapshot }} BrowserUploadOperation */
/**
 * @typedef {{ action: "press", value: string, target?: undefined, values?: undefined, direction?: undefined, amount?: undefined }
 *   | { action: "scroll", direction?: ScrollDirection, amount?: number, target?: undefined, value?: string, values?: undefined }
 *   | { action: "fill" | "type", target: BrowserTarget, value: string, values?: undefined, direction?: undefined, amount?: undefined }
 *   | { action: "select", target: BrowserTarget, values: string[], value?: string, direction?: undefined, amount?: undefined }
 *   | { action: "click" | "dblclick" | "hover" | "focus" | "check" | "uncheck", target: BrowserTarget, value?: string, values?: undefined, direction?: undefined, amount?: undefined }} BrowserStepItem
 */
/**
 * @typedef {{ type: "steps", tabRef: string, profileRef: string, origin: string, expectedRevision: number, steps: BrowserStepItem[], after?: AfterSnapshot, captureLearning?: boolean }} BrowserStepsOperation
 */
/**
 * @typedef {{ type: "act", tabRef: string, profileRef: string, origin: string, expectedRevision: number, after?: AfterSnapshot, captureLearning?: boolean }
 *   & ({ action: "press", value: string, target?: undefined, values?: undefined, secret?: undefined, usernameTarget?: undefined }
 *     | { action: "scroll", direction?: ScrollDirection, amount?: number, target?: undefined, value?: string, values?: undefined, secret?: undefined, usernameTarget?: undefined }
 *     | { action: "fill" | "type", target: BrowserTarget, value: string, values?: undefined, secret?: undefined, usernameTarget?: undefined }
 *     | { action: "fill", target: Extract<BrowserTarget, { nodeRef: string }>, secret: string, usernameTarget?: UsernameTarget, value?: undefined, values?: undefined }
 *     | { action: "select", target: BrowserTarget, values: string[], value?: string, secret?: undefined, usernameTarget?: undefined }
 *     | { action: "click" | "dblclick" | "hover" | "focus" | "check" | "uncheck", target: BrowserTarget, value?: string, values?: undefined, secret?: undefined, usernameTarget?: undefined })} BrowserActOperation
 */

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
  if (kind !== TARGET_KIND.role && name !== undefined) {
    throw new BrowserToolHostError("invalid_browser_request", "Browser target name requires role");
  }
  return {
    kind,
    value: targetValue,
    ...(name === undefined ? {} : { name }),
    exact
  };
}

/** @param {unknown} value @returns {UsernameTarget} */
function parseUsernameTarget(value) {
  const input = record(value);
  if (!input) throw new BrowserToolHostError("invalid_browser_request", "Invalid username target");
  const nodeRef = string(input.nodeRef, "username node ref", { max: 32, pattern: NODE_REF });
  if (input.kind !== undefined || input.value !== undefined || input.name !== undefined) {
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "Username target must specify a node ref"
    );
  }
  const exact = optionalBoolean(input.exact, "username target exact flag") ?? true;
  return { nodeRef, exact };
}

/** @param {Record<string, unknown>} input */
function writeTarget(input) {
  return {
    tabRef: string(input.tabRef, "browser tab ref", { max: 128, pattern: TAB_REF }),
    profileRef: string(input.profileRef, "browser profile ref", { max: 64, pattern: PROFILE_REF }),
    origin: exactOrigin(input.origin),
    expectedRevision: integer(
      input.expectedRevision,
      "browser revision",
      0,
      Number.MAX_SAFE_INTEGER
    )
  };
}

/**
 * @param {Record<string, unknown>} input
 * @param {{ allowSecret: boolean }} options
 */
function parseActionFields(input, { allowSecret }) {
  const action = string(input.action, "browser action", { max: 32 });
  if (!isOneOf(ACTIONS, action))
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser action");
  const target = input.target === undefined ? undefined : parseTarget(input.target);
  const valueText = optionalString(input.value, "browser action value", { min: 0, max: 20_000 });
  if (!allowSecret && input.secret !== undefined) {
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "Secrets are not allowed in batched browser steps"
    );
  }
  const secret = allowSecret
    ? optionalString(input.secret, "site secret name", {
        max: 48,
        pattern: SECRET_NAME
      })
    : undefined;
  if (
    secret !== undefined &&
    (action !== ACTION.fill ||
      valueText !== undefined ||
      input.values !== undefined ||
      target?.nodeRef === undefined)
  ) {
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "A site secret fills one field by its node ref, with no value"
    );
  }
  if (input.usernameTarget !== undefined && (secret === undefined || action !== ACTION.fill)) {
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "Username target requires a site secret fill action"
    );
  }
  const usernameTarget =
    input.usernameTarget === undefined ? undefined : parseUsernameTarget(input.usernameTarget);
  if (usernameTarget !== undefined && usernameTarget.nodeRef === target?.nodeRef) {
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "Username target and secret target must be different fields"
    );
  }
  const values = input.values;
  if (
    values !== undefined &&
    (!Array.isArray(values) || values.length < 1 || values.length > 100)
  ) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser select values");
  }
  const parsedValues = values?.map((item) => string(item, "browser select value", { max: 20_000 }));
  const direction = optionalString(input.direction, "browser scroll direction", { max: 8 });
  if (direction !== undefined && !isOneOf(DIRECTIONS, direction)) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser scroll direction");
  }
  const amount =
    input.amount === undefined
      ? undefined
      : integer(input.amount, "browser scroll amount", 1, 10_000);
  if (
    action === ACTION.press || action === ACTION.scroll
      ? target !== undefined
      : target === undefined
  ) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid target for browser action");
  }
  if (
    target &&
    target.nodeRef === undefined &&
    action !== ACTION.click &&
    action !== ACTION.hover &&
    action !== ACTION.fill &&
    action !== ACTION.check
  ) {
    throw new BrowserToolHostError("invalid_browser_request", "This action requires a node ref");
  }
  if (
    (action === ACTION.fill || action === ACTION.type || action === ACTION.press) &&
    valueText === undefined &&
    secret === undefined
  ) {
    throw new BrowserToolHostError("invalid_browser_request", "Browser action value is required");
  }
  if ((action === ACTION.select) !== (parsedValues !== undefined)) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser select values");
  }
  if (action !== ACTION.scroll && (direction !== undefined || amount !== undefined)) {
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "Scroll options require scroll action"
    );
  }
  return {
    action,
    ...(target === undefined ? {} : { target }),
    ...(valueText === undefined ? {} : { value: valueText }),
    ...(secret === undefined ? {} : { secret }),
    ...(usernameTarget === undefined ? {} : { usernameTarget }),
    ...(parsedValues === undefined ? {} : { values: parsedValues }),
    ...(direction === undefined ? {} : { direction }),
    ...(amount === undefined ? {} : { amount })
  };
}

/** @param {Record<string, unknown>} input @returns {BrowserActOperation} */
function parseActOperation(input) {
  const fields = parseActionFields(input, { allowSecret: true });
  const after = parseAfterSnapshot(input.after);
  const captureLearning = optionalBoolean(input.captureLearning, "capture learning flag");
  return /** @type {BrowserActOperation} */ ({
    type: "act",
    ...writeTarget(input),
    ...fields,
    ...(after === undefined ? {} : { after }),
    ...(captureLearning === undefined ? {} : { captureLearning })
  });
}

/** @param {Record<string, unknown>} input @returns {BrowserStepsOperation} */
function parseStepsOperation(input) {
  const rawSteps = input.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length < 1 || rawSteps.length > MAX_BATCH_STEPS) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser steps");
  }
  const steps = rawSteps.map((item) => {
    const step = record(item);
    if (!step) throw new BrowserToolHostError("invalid_browser_request", "Invalid browser step");
    return /** @type {BrowserStepItem} */ (parseActionFields(step, { allowSecret: false }));
  });
  const after = parseAfterSnapshot(input.after);
  const captureLearning = optionalBoolean(input.captureLearning, "capture learning flag");
  return {
    type: "steps",
    ...writeTarget(input),
    steps,
    ...(after === undefined ? {} : { after }),
    ...(captureLearning === undefined ? {} : { captureLearning })
  };
}

/** @param {Record<string, unknown>} input @returns {BrowserUploadOperation} */
function parseUploadOperation(input) {
  const files = input.files;
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_UPLOAD_FILES) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid files to upload");
  }
  const after = parseAfterSnapshot(input.after);
  return {
    type: "upload",
    ...writeTarget(input),
    nodeRef: string(input.nodeRef, "browser node ref", { max: 32, pattern: NODE_REF }),
    files: files.map((file) => {
      const value = string(file, "file to upload", { min: 2, max: 4_096 });
      if (!path.isAbsolute(value)) {
        throw new BrowserToolHostError("invalid_browser_request", "Invalid file to upload");
      }
      return value;
    }),
    ...(after === undefined ? {} : { after })
  };
}

module.exports = {
  ACTION,
  TARGET_KIND,
  parseActOperation,
  parseStepsOperation,
  parseUploadOperation,
  writeTarget
};
