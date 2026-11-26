const fs = require("node:fs/promises");
const path = require("node:path");
const { writeAtomic } = require("./vendor/std.cjs");
const { isMissingFile } = require("./errno-values.cjs");
const { parseJsonText } = require("./unknown.cjs");
const { CodexAuthError, parseStoredTokens, sameTokens, storedJson } = require("./codex-tokens.cjs");

/**
 * @param {{ safeStorage: import("./codex-tokens.cjs").CodexSafeStorage, encryptedPath: string }} options
 */
function createCodexTokenStore({ safeStorage, encryptedPath }) {
  /** @type {Promise<unknown>} */
  let storageTail = Promise.resolve();

  /**
   * @template T
   * @param {() => Promise<T>} operation
   * @returns {Promise<T>}
   */
  function mutateStorage(operation) {
    const run = storageTail.then(operation, operation);
    storageTail = run.catch(() => {});
    return run;
  }

  function encryptionAvailable() {
    try {
      return (
        typeof safeStorage.isEncryptionAvailable === "function" &&
        safeStorage.isEncryptionAvailable()
      );
    } catch {
      return false;
    }
  }

  /** @returns {Promise<Readonly<import("./codex-tokens.cjs").CodexTokens> | null>} */
  async function read() {
    let encrypted;
    try {
      encrypted = await fs.readFile(encryptedPath);
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw new CodexAuthError("saved_credentials");
    }
    try {
      return parseStoredTokens(parseJsonText(safeStorage.decryptString(encrypted)));
    } catch {
      throw new CodexAuthError("saved_credentials");
    }
  }

  /** @param {import("./codex-tokens.cjs").CodexTokens} nextTokens */
  async function writeUnlocked(nextTokens) {
    if (!encryptionAvailable()) throw new CodexAuthError("secure_storage");
    await fs.mkdir(path.dirname(encryptedPath), { recursive: true, mode: 0o700 });
    try {
      const encrypted = safeStorage.encryptString(storedJson(nextTokens));
      if (!Buffer.isBuffer(encrypted)) throw new CodexAuthError("secure_storage");
      await writeAtomic(encryptedPath, encrypted);
    } catch (error) {
      throw error instanceof CodexAuthError ? error : new CodexAuthError("secure_storage");
    }
    const verified = await read();
    if (verified === null || !sameTokens(nextTokens, verified))
      throw new CodexAuthError("secure_storage");
    return verified;
  }

  return {
    encryptionAvailable,
    read,
    /** @param {import("./codex-tokens.cjs").CodexTokens} nextTokens */
    write: (nextTokens) => mutateStorage(() => writeUnlocked(nextTokens)),
    /** @param {import("./codex-tokens.cjs").CodexTokens} expected */
    removeIfMatches: (expected) =>
      mutateStorage(async () => {
        const current = await read().catch(() => null);
        if (sameTokens(current, expected)) await fs.rm(encryptedPath, { force: true });
      }),
    remove: () => mutateStorage(() => fs.rm(encryptedPath, { force: true }))
  };
}

module.exports = { createCodexTokenStore };
