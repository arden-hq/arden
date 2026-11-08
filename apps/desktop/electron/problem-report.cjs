const fs = require("node:fs/promises");
const os = require("node:os");
const { errorCode, isRecord } = require("./unknown.cjs");
const { cutText } = require("./vendor/std.cjs");

const MAX_LOG_LINES = 200;
const MAX_LOG_BYTES = 64 * 1024;
const MAX_LINE_CHARS = 2000;
const MAX_DETAIL_CHARS = 1000;
const MAX_TEXT_FIELD_CHARS = 80;
const TAIL_BYTES = 1024 * 1024;

const REMOVED = "[removed]";

const SECRET_FIELD =
  /^(?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|id[_-]?token|secret|client[_-]?secret|password|passwd|pwd|authorization|auth|cookie|set-cookie|capability|credential|credentials|session[_-]?key|private[_-]?key)$/i;
const TEXT_FIELD =
  /^(?:content|text|message|messages|prompt|arguments|args|input|output|body|query|instructions|comment|summary|transcript|reply|answer|delta|reasoning)$/i;

/** @type {readonly [RegExp, string][]} */
const PATTERNS = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, `$1 ${REMOVED}`],
  [
    /\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd|authorization|cookie|capability)(\s*["']?\s*[=:]\s*["']?)(?!\[removed\]|Bearer\b|Basic\b)[^\s"'&,;}]+/gi,
    `$1$2${REMOVED}`
  ],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, REMOVED],
  [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}/g, REMOVED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REMOVED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REMOVED],
  [/\bya29\.[0-9A-Za-z_.-]+/g, REMOVED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REMOVED],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [
    /(?<![A-Za-z0-9_=-])(?=[A-Za-z0-9_=-]*\d)(?=[A-Za-z0-9_=-]*[A-Za-z])[A-Za-z0-9_=-]{40,}/g,
    REMOVED
  ]
];

/**
 * @param {string} text
 * @param {{ home: string }} options
 * @returns {string}
 */
function redactText(text, { home }) {
  let result = text;
  if (home.length > 1) result = result.split(home).join("~");
  result = result.replace(/\/Users\/[^/\s"'`]+/g, "~");
  for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement);
  return result;
}

/**
 * @param {unknown} value
 * @param {string | undefined} key
 * @param {{ home: string }} options
 * @returns {unknown}
 */
function redactValue(value, key, options) {
  if (typeof value === "string") {
    if (key !== undefined && SECRET_FIELD.test(key)) return REMOVED;
    const nested = parseJsonObject(value);
    if (nested !== undefined) return JSON.stringify(redactValue(nested, undefined, options));
    if (key !== undefined && TEXT_FIELD.test(key) && value.length > MAX_TEXT_FIELD_CHARS)
      return `[removed ${value.length} chars]`;
    return redactText(value, options);
  }
  if (Array.isArray(value)) {
    if (key !== undefined && TEXT_FIELD.test(key)) return `[removed ${value.length} items]`;
    return value.map((item) => redactValue(item, undefined, options));
  }
  if (isRecord(value)) {
    if (key !== undefined && TEXT_FIELD.test(key)) return REMOVED;
    return Object.fromEntries(
      Object.entries(value).map(([field, item]) => [
        field,
        SECRET_FIELD.test(field) ? REMOVED : redactValue(item, field, options)
      ])
    );
  }
  return value;
}

/** @param {string} text @returns {Record<string, unknown> | undefined} */
function parseJsonObject(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return isRecord(parsed) && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {string} line
 * @param {{ home: string }} options
 * @returns {string}
 */
function redactLogLine(line, options) {
  const record = parseJsonObject(line);
  const redacted =
    record === undefined
      ? redactText(line, options)
      : JSON.stringify(redactValue(record, undefined, options));
  return cutText(redacted, MAX_LINE_CHARS);
}

/**
 * @param {readonly string[]} rawLines
 * @param {{ home: string }} options
 * @returns {string[]}
 */
function redactLog(rawLines, options) {
  return boundLog(
    rawLines
      .filter((line) => line.trim() !== "")
      .slice(-MAX_LOG_LINES)
      .map((line) => redactLogLine(line, options))
  );
}

/** @param {string[]} lines */
function boundLog(lines) {
  let bytes = lines.reduce((total, line) => total + Buffer.byteLength(line) + 1, 0);
  while (bytes > MAX_LOG_BYTES && lines.length > 0) {
    const dropped = lines.shift();
    bytes -= Buffer.byteLength(dropped ?? "") + 1;
  }
  return lines;
}

const MAX_DESKTOP_LINES = 30;

/**
 * @param {readonly string[]} service
 * @param {readonly string[]} desktop
 * @returns {string[]}
 */
function mergeProblemLogs(service, desktop) {
  const records = desktop.slice(-MAX_DESKTOP_LINES);
  return boundLog([...service.slice(-(MAX_LOG_LINES - records.length)), ...records]);
}

/**
 * @param {{ filePath: string, home: string }} options
 * @returns {Promise<string[]>}
 */
async function readProblemLog({ filePath, home }) {
  let handle;
  try {
    handle = await fs.open(filePath, "r");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split("\n");
    if (length < size) lines.shift();
    return redactLog(lines, { home });
  } finally {
    await handle.close();
  }
}

/**
 * @typedef {{ reason: string, detail: string, log: string[] | null }} ProblemAttachment
 */
/**
 * @param {unknown} value
 * @param {{ home: string }} options
 * @returns {ProblemAttachment}
 */
function normalizeProblem(value, options) {
  if (
    !isRecord(value) ||
    typeof value.reason !== "string" ||
    !/^[a-z_]{1,64}$/.test(value.reason) ||
    typeof value.detail !== "string" ||
    value.detail.length > MAX_DETAIL_CHARS * 2 ||
    (value.log !== null &&
      (!Array.isArray(value.log) ||
        value.log.length > MAX_LOG_LINES ||
        !value.log.every((line) => typeof line === "string" && line.length <= MAX_LINE_CHARS * 2)))
  )
    throw new Error("Invalid problem");
  return {
    reason: value.reason,
    detail: cutText(redactText(value.detail, options), MAX_DETAIL_CHARS),
    log: value.log === null ? null : redactLog(value.log, options)
  };
}

function systemName() {
  if (process.platform !== "darwin") return `${os.type()} ${os.release()} (${process.arch})`;
  const version = /** @type {{ getSystemVersion?: () => string }} */ (process).getSystemVersion?.();
  const chip = os.cpus()[0]?.model ?? process.arch;
  return `macOS ${(version ?? os.release()).replace(/\.0$/, "")} (${chip})`;
}

module.exports = {
  redactText,
  readProblemLog,
  mergeProblemLogs,
  normalizeProblem,
  systemName
};
