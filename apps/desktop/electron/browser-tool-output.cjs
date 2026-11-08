const { isRecord } = require("./unknown.cjs");
const { cutText } = require("./vendor/std.cjs");

const MAX_RESULT_CHARS = 50_000;
const MAX_PREVIEW_CHARS = 500;

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function record(value) {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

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

/**
 * @param {string} text
 * @param {number} max
 */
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

/**
 * agent-browser does not apply --max-output to --json results: a snapshot's
 * text, its ref map and read's page text come back whole. Hold the page text
 * to the caller's budget and drop the ref map; every ref already sits in the
 * snapshot text, and agent-browser keeps its own map for actions.
 * @param {unknown} value an agentData() result
 * @param {number} maxChars
 * @returns {unknown}
 */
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

/**
 * @template {{ result: string, preview: string }} T
 * @param {T} output
 * @returns {T}
 */
function boundOutput(output) {
  return {
    ...output,
    result: truncateText(output.result, MAX_RESULT_CHARS),
    preview: truncateText(output.preview, MAX_PREVIEW_CHARS).trim() || "Browser result"
  };
}

/** @param {unknown} value */
function renderAgentData(value) {
  return typeof value === "string" ? value : JSON.stringify(value ?? {}, null, 2);
}

/**
 * @param {unknown} value an agentData() result
 * @returns {Record<string, string>}
 */
function snapshotTargets(value) {
  const outer = record(value);
  const page = outer && "untrusted_content" in outer ? record(outer.data) : outer;
  const refs = record(page?.refs);
  /** @type {Record<string, string>} */
  const targets = {};
  let remaining = 24_000;
  for (const [ref, value] of Object.entries(refs ?? {}).slice(0, 512)) {
    const target = record(value);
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

module.exports = { agentData, boundOutput, boundPageData, renderAgentData, snapshotTargets };
