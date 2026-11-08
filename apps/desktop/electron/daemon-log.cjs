const fs = require("node:fs/promises");
const path = require("node:path");
const { errorCode } = require("./unknown.cjs");

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

/** @typedef {{ append(record: Record<string, unknown>): void, flush(): Promise<void> }} DaemonLog */

/**
 * @param {{ filePath?: string | null, maxBytes?: number }} [options]
 * @returns {Readonly<DaemonLog>}
 */
function createDaemonLog(options = {}) {
  const { filePath = null, maxBytes = DEFAULT_MAX_BYTES } = options;

  if (filePath === null) {
    return Object.freeze({
      append() {},
      flush: async () => {}
    });
  }
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) {
    throw new TypeError("The daemon log path must be absolute");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError("The daemon log size must be a positive integer");
  }
  const logPath = filePath;

  /** @type {Promise<void>} */
  let queued = Promise.resolve();
  /** @type {number | undefined} */
  let size;

  async function prepare() {
    if (size !== undefined) return size;
    await fs.mkdir(path.dirname(logPath), { recursive: true, mode: 0o700 });
    size = await fs
      .stat(logPath)
      .then((stat) => stat.size)
      .catch((error) => {
        if (errorCode(error) === "ENOENT") return 0;
        throw error;
      });
    return size;
  }

  async function rotate() {
    const backupPath = `${logPath}.1`;
    await fs.rm(backupPath, { force: true });
    await fs.rename(logPath, backupPath).catch((error) => {
      if (errorCode(error) !== "ENOENT") throw error;
    });
    size = 0;
    return size;
  }

  /** @type {string[]} */
  let pending = [];

  async function writePending() {
    const text = pending.join("");
    pending = [];
    let known = await prepare();
    const bytes = Buffer.byteLength(text);
    if (known > 0 && known + bytes > maxBytes) known = await rotate();
    await fs.appendFile(logPath, text, { encoding: "utf8", mode: 0o600 });
    size = known + bytes;
  }

  /** @param {Record<string, unknown>} record */
  function append(record) {
    pending.push(`${JSON.stringify({ timestamp: new Date().toISOString(), ...record })}\n`);
    if (pending.length > 1) return;
    queued = queued.then(writePending).catch(() => {});
  }

  return Object.freeze({ append, flush: () => queued });
}

module.exports = {
  createDaemonLog
};
