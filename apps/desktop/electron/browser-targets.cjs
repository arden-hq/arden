const { isRecord } = require("./unknown.cjs");
const { TARGET_KIND } = require("./browser-tool-act-request.cjs");

/** @typedef {import("./browser-tool-act-request.cjs").BrowserTarget} BrowserTarget */
/** @typedef {Exclude<BrowserTarget["kind"], undefined>} TargetKind */
/** @typedef {import("./browser-tool-host.cjs").BrowserToolAdapter} BrowserToolAdapter */

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function record(value) {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

/**
 * @param {BrowserTarget} target
 * @param {string} action
 * @param {readonly string[]} [values]
 * @returns {{ command: string, args: string[] }}
 */
function targetArgs(target, action, values = []) {
  if (target.nodeRef !== undefined) return { command: action, args: [target.nodeRef, ...values] };
  if (target.kind === TARGET_KIND.role) {
    const args = ["role", target.value, action, ...values];
    if (target.name) args.push("--name", target.name);
    if (target.exact) args.push("--exact");
    return { command: "find", args };
  }
  const args = [target.kind, target.value, action, ...values];
  if (target.exact) args.push("--exact");
  return { command: "find", args };
}

const TARGET_MISS =
  /^(?:No element found\b|Unknown ref:|\d+ elements have role\b|Target \S+ is not a file input element\b)/u;

/**
 * @param {unknown} reply an adapter result before agentData()
 * @returns {string | undefined}
 */
function targetMiss(reply) {
  const input = record(reply);
  const error = input?.success === false ? input.error : undefined;
  return typeof error === "string" && TARGET_MISS.test(error) ? error : undefined;
}

/** @param {string} name */
const shownName = (name) => name.replace(/\s+/gu, "");

/**
 * @param {BrowserToolAdapter} adapter
 * @param {string} tabRef
 * @param {Extract<BrowserTarget, { kind: TargetKind }>} target
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<string | undefined>}
 */
async function resolveRoleByShownName(adapter, tabRef, target, signal) {
  if (!target.name) return undefined;
  const reply = await adapter
    .execute(tabRef, "snapshot", ["-i"], { signal, timeoutMs: 30_000 })
    .catch(() => undefined);
  const refs = record(record(record(reply)?.data)?.refs);
  if (!refs) return undefined;
  const role = target.value.toLowerCase();
  const wanted = shownName(target.name);
  const matches = Object.entries(refs).filter(([, entry]) => {
    const node = record(entry);
    if (typeof node?.role !== "string" || typeof node.name !== "string") return false;
    if (node.role.toLowerCase() !== role) return false;
    const name = shownName(node.name);
    return target.exact ? name === wanted : name.toLowerCase().includes(wanted.toLowerCase());
  });
  return matches.length === 1 ? `@${matches[0][0]}` : undefined;
}

module.exports = { resolveRoleByShownName, targetArgs, targetMiss };
