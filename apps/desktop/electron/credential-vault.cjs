const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { writeAtomic } = require("./vendor/std.cjs");
const { parseJsonText } = require("./unknown.cjs");
const { isMissingFile } = require("./errno-values.cjs");
const {
  CREDENTIAL_VAULT_ERROR_CODE,
  CredentialVaultError,
  MAX_ENTRIES,
  SHARD_FORMAT_VERSION,
  SHARD_KIND,
  assertSameBinding,
  parseClient,
  parseClientReference,
  parseClientShard,
  parseDocument,
  parseDocumentShard,
  parseDocumentTarget,
  parseOAuthCredentials,
  parseOAuthShard,
  parseOAuthTarget,
  parseState,
  parseTransportSecrets,
  parseTransportShard,
  parseTransportTarget,
  sameReference
} = require("./credential-vault-state.cjs");

/** @typedef {import("./credential-vault-state.cjs").VaultSafeStorage} VaultSafeStorage */
/** @typedef {import("./credential-vault-state.cjs").OAuthTarget} OAuthTarget */
/** @typedef {import("./credential-vault-state.cjs").TransportTarget} TransportTarget */
/** @typedef {import("./credential-vault-state.cjs").DocumentTarget} DocumentTarget */
/** @typedef {import("./credential-vault-state.cjs").ClientReference} ClientReference */
/** @typedef {import("./credential-vault-state.cjs").ShardKind} ShardKind */

const MAX_ENCRYPTED_BYTES = 640 * 1_024;
const MAX_PLAINTEXT_BYTES = 512 * 1_024;
const MAX_TOTAL_ENCRYPTED_BYTES = 32 * 1_024 * 1_024;
const SHARD_FILE_PATTERN = /^(oauth|clients|transport|documents)-[0-9a-f]{64}\.bin$/;

/** @param {ShardKind} kind @param {readonly string[]} keyParts */
function shardFilename(kind, keyParts) {
  const digest = crypto
    .createHash("sha256")
    .update(`${kind}\0${keyParts.join("\0")}`, "utf8")
    .digest("hex");
  return `${kind}-${digest}.bin`;
}

/** @param {{ safeStorage?: VaultSafeStorage, userDataPath?: unknown }} [options] */
function createCredentialVault(options) {
  const { safeStorage, userDataPath } = options ?? {};

  if (
    !safeStorage ||
    typeof safeStorage.encryptString !== "function" ||
    typeof safeStorage.decryptString !== "function"
  )
    throw new TypeError("Electron safeStorage is required");
  if (typeof userDataPath !== "string" || !path.isAbsolute(userDataPath)) {
    throw new TypeError("The Electron userData path must be absolute");
  }
  const storage = safeStorage;

  const authDirectory = path.join(userDataPath, "auth");
  const legacyPath = path.join(authDirectory, "credentials.bin");
  const vaultDirectory = path.join(authDirectory, "vault");
  /** @type {Promise<unknown>} */
  let storageTail = Promise.resolve();
  let migrated = false;

  /**
   * @template T
   * @param {() => Promise<T>} operation
   * @returns {Promise<T>}
   */
  function runExclusive(operation) {
    const run = storageTail.then(operation, operation);
    storageTail = run.catch(() => {});
    return run;
  }

  function encryptionAvailable() {
    try {
      if (typeof storage.isEncryptionAvailable !== "function" || !storage.isEncryptionAvailable())
        return false;
      return true;
    } catch {
      return false;
    }
  }

  async function ensureVaultDirectory() {
    await fs.mkdir(authDirectory, { recursive: true, mode: 0o700 });
    await fs.chmod(authDirectory, 0o700);
    await fs.mkdir(vaultDirectory, { recursive: true, mode: 0o700 });
    await fs.chmod(vaultDirectory, 0o700);
  }

  /**
   * @template T
   * @param {string} filePath
   * @param {(parsed: unknown) => T} decode
   * @returns {Promise<T | null>}
   */
  async function readEncryptedFile(filePath, decode) {
    if (!encryptionAvailable()) throw new CredentialVaultError("unavailable");
    let handle;
    try {
      handle = await fs.open(filePath, "r");
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw new CredentialVaultError("operation");
    }
    try {
      const file = await handle.stat();
      if (!file.isFile() || file.size < 1 || file.size > MAX_ENCRYPTED_BYTES) {
        throw new CredentialVaultError("corrupt");
      }
      const encrypted = await handle.readFile();
      const plaintext = storage.decryptString(encrypted);
      if (
        typeof plaintext !== "string" ||
        Buffer.byteLength(plaintext, "utf8") > MAX_PLAINTEXT_BYTES
      )
        throw new CredentialVaultError("corrupt");
      return decode(parseJsonText(plaintext));
    } catch (error) {
      if (
        error instanceof CredentialVaultError &&
        error.code === CREDENTIAL_VAULT_ERROR_CODE.corrupt
      )
        throw error;
      throw new CredentialVaultError("corrupt");
    } finally {
      await handle.close().catch(() => {});
    }
  }

  /** @param {ShardKind} kind @param {string} targetFilename @param {number} nextBytes */
  async function assertVaultCapacity(kind, targetFilename, nextBytes) {
    let entries;
    try {
      entries = await fs.readdir(vaultDirectory);
    } catch (error) {
      if (isMissingFile(error)) return;
      throw new CredentialVaultError("operation");
    }
    const kindPrefix = `${kind}-`;
    let kindEntries = 0;
    let totalBytes = 0;
    for (const name of entries) {
      if (name === targetFilename || !SHARD_FILE_PATTERN.test(name)) continue;
      if (name.startsWith(kindPrefix)) kindEntries += 1;
      try {
        const stats = await fs.lstat(path.join(vaultDirectory, name));
        if (stats.isFile()) totalBytes += stats.size;
      } catch (error) {
        if (!isMissingFile(error)) throw new CredentialVaultError("operation");
      }
    }
    if (kindEntries >= MAX_ENTRIES || totalBytes + nextBytes > MAX_TOTAL_ENCRYPTED_BYTES) {
      throw new CredentialVaultError("invalid");
    }
  }

  /** @param {ShardKind} kind @param {readonly string[]} keyParts @param {unknown} payload */
  async function writeShard(kind, keyParts, payload) {
    if (!encryptionAvailable()) throw new CredentialVaultError("unavailable");
    const plaintext = JSON.stringify(payload);
    if (Buffer.byteLength(plaintext, "utf8") > MAX_PLAINTEXT_BYTES) {
      throw new CredentialVaultError("invalid");
    }
    const filename = shardFilename(kind, keyParts);
    const targetPath = path.join(vaultDirectory, filename);
    try {
      const encrypted = storage.encryptString(plaintext);
      if (!Buffer.isBuffer(encrypted) || encrypted.byteLength > MAX_ENCRYPTED_BYTES) {
        throw new CredentialVaultError("unavailable");
      }
      await assertVaultCapacity(kind, filename, encrypted.byteLength);
      await ensureVaultDirectory();
      await writeAtomic(targetPath, encrypted);
    } catch (error) {
      if (error instanceof CredentialVaultError) throw error;
      throw new CredentialVaultError("operation");
    }
  }

  /** @param {ShardKind} kind @param {readonly string[]} keyParts */
  async function removeShard(kind, keyParts) {
    if (!encryptionAvailable()) throw new CredentialVaultError("unavailable");
    const targetPath = path.join(vaultDirectory, shardFilename(kind, keyParts));
    try {
      await fs.unlink(targetPath);
    } catch (error) {
      if (isMissingFile(error)) return;
      throw new CredentialVaultError("operation");
    }
  }

  async function ensureMigrated() {
    if (migrated) return;
    if (!encryptionAvailable()) throw new CredentialVaultError("unavailable");
    const legacy = await readEncryptedFile(legacyPath, parseState);
    if (legacy === null) {
      migrated = true;
      return;
    }
    for (const entry of legacy.oauth) {
      await writeShard(SHARD_KIND.oauth, [entry.target.credentialKey], {
        version: SHARD_FORMAT_VERSION,
        kind: SHARD_KIND.oauth,
        target: entry.target,
        credentials: entry.credentials
      });
    }
    for (const entry of legacy.clients) {
      await writeShard(
        SHARD_KIND.clients,
        [entry.reference.clientIdReference, entry.reference.clientSecretReference],
        {
          version: SHARD_FORMAT_VERSION,
          kind: SHARD_KIND.clients,
          reference: entry.reference,
          client: entry.client
        }
      );
    }
    for (const entry of legacy.transport) {
      await writeShard(SHARD_KIND.transport, [entry.target.secretKey], {
        version: SHARD_FORMAT_VERSION,
        kind: SHARD_KIND.transport,
        target: entry.target,
        secrets: entry.secrets
      });
    }
    for (const entry of legacy.documents) {
      await writeShard(SHARD_KIND.documents, [entry.target.documentKey], {
        version: SHARD_FORMAT_VERSION,
        kind: SHARD_KIND.documents,
        target: entry.target,
        value: entry.value
      });
    }
    try {
      await fs.unlink(legacyPath);
    } catch (error) {
      if (!isMissingFile(error)) throw new CredentialVaultError("operation");
    }
    migrated = true;
  }

  /** @param {OAuthTarget} validTarget */
  async function readOAuthShard(validTarget) {
    const filePath = path.join(
      vaultDirectory,
      shardFilename(SHARD_KIND.oauth, [validTarget.credentialKey])
    );
    const shard = await readEncryptedFile(filePath, parseOAuthShard);
    if (shard === null) return null;
    if (shard.target.credentialKey !== validTarget.credentialKey) {
      throw new CredentialVaultError("corrupt");
    }
    return shard;
  }

  /** @param {ClientReference} validReference */
  async function readClientShard(validReference) {
    const filePath = path.join(
      vaultDirectory,
      shardFilename(SHARD_KIND.clients, [
        validReference.clientIdReference,
        validReference.clientSecretReference
      ])
    );
    const shard = await readEncryptedFile(filePath, parseClientShard);
    if (shard === null) return null;
    if (!sameReference(shard.reference, validReference)) {
      throw new CredentialVaultError("corrupt");
    }
    return shard;
  }

  /** @param {TransportTarget} validTarget */
  async function readTransportShard(validTarget) {
    const filePath = path.join(
      vaultDirectory,
      shardFilename(SHARD_KIND.transport, [validTarget.secretKey])
    );
    const shard = await readEncryptedFile(filePath, parseTransportShard);
    if (shard === null) return null;
    if (shard.target.secretKey !== validTarget.secretKey) {
      throw new CredentialVaultError("corrupt");
    }
    return shard;
  }

  /** @param {DocumentTarget} validTarget */
  async function readDocumentShard(validTarget) {
    const filePath = path.join(
      vaultDirectory,
      shardFilename(SHARD_KIND.documents, [validTarget.documentKey])
    );
    const shard = await readEncryptedFile(filePath, parseDocumentShard);
    if (shard === null) return null;
    if (shard.target.documentKey !== validTarget.documentKey) {
      throw new CredentialVaultError("corrupt");
    }
    return shard;
  }

  /** @param {unknown} target */
  async function read(target) {
    const validTarget = parseOAuthTarget(target);
    return runExclusive(async () => {
      await ensureMigrated();
      const entry = await readOAuthShard(validTarget);
      if (!entry) return null;
      assertSameBinding(entry.target.binding, validTarget.binding);
      return entry.credentials;
    });
  }

  /** @param {unknown} target @param {unknown} credentials */
  async function write(target, credentials) {
    const validTarget = parseOAuthTarget(target);
    const validCredentials = parseOAuthCredentials(credentials);
    return runExclusive(async () => {
      await ensureMigrated();
      const existing = await readOAuthShard(validTarget);
      if (existing) assertSameBinding(existing.target.binding, validTarget.binding);
      await writeShard(SHARD_KIND.oauth, [validTarget.credentialKey], {
        version: SHARD_FORMAT_VERSION,
        kind: SHARD_KIND.oauth,
        target: validTarget,
        credentials: validCredentials
      });
    });
  }

  /** @param {unknown} target */
  async function clear(target) {
    const validTarget = parseOAuthTarget(target);
    return runExclusive(async () => {
      await ensureMigrated();
      const existing = await readOAuthShard(validTarget);
      if (!existing) return;
      assertSameBinding(existing.target.binding, validTarget.binding);
      await removeShard(SHARD_KIND.oauth, [validTarget.credentialKey]);
    });
  }

  /** @param {unknown} reference */
  async function resolveClient(reference) {
    const validReference = parseClientReference(reference);
    return runExclusive(async () => {
      await ensureMigrated();
      const entry = await readClientShard(validReference);
      return entry?.client ?? null;
    });
  }

  /** @param {unknown} reference @param {unknown} client */
  async function setClient(reference, client) {
    const validReference = parseClientReference(reference);
    const validClient = parseClient(client);
    return runExclusive(async () => {
      await ensureMigrated();
      await readClientShard(validReference);
      await writeShard(
        SHARD_KIND.clients,
        [validReference.clientIdReference, validReference.clientSecretReference],
        {
          version: SHARD_FORMAT_VERSION,
          kind: SHARD_KIND.clients,
          reference: validReference,
          client: validClient
        }
      );
    });
  }

  /** @param {unknown} reference */
  async function clearClient(reference) {
    const validReference = parseClientReference(reference);
    return runExclusive(async () => {
      await ensureMigrated();
      const existing = await readClientShard(validReference);
      if (!existing) return;
      await removeShard(SHARD_KIND.clients, [
        validReference.clientIdReference,
        validReference.clientSecretReference
      ]);
    });
  }

  /** @param {unknown} target */
  async function readTransportSecrets(target) {
    const validTarget = parseTransportTarget(target);
    return runExclusive(async () => {
      await ensureMigrated();
      const entry = await readTransportShard(validTarget);
      if (!entry) return null;
      assertSameBinding(entry.target.binding, validTarget.binding);
      return entry.secrets;
    });
  }

  /** @param {unknown} target @param {unknown} secrets */
  async function writeTransportSecrets(target, secrets) {
    const validTarget = parseTransportTarget(target);
    const validSecrets = parseTransportSecrets(secrets);
    return runExclusive(async () => {
      await ensureMigrated();
      const existing = await readTransportShard(validTarget);
      if (existing) assertSameBinding(existing.target.binding, validTarget.binding);
      await writeShard(SHARD_KIND.transport, [validTarget.secretKey], {
        version: SHARD_FORMAT_VERSION,
        kind: SHARD_KIND.transport,
        target: validTarget,
        secrets: validSecrets
      });
    });
  }

  /** @param {unknown} target */
  async function clearTransportSecrets(target) {
    const validTarget = parseTransportTarget(target);
    return runExclusive(async () => {
      await ensureMigrated();
      const existing = await readTransportShard(validTarget);
      if (!existing) return;
      assertSameBinding(existing.target.binding, validTarget.binding);
      await removeShard(SHARD_KIND.transport, [validTarget.secretKey]);
    });
  }

  /** @param {unknown} target */
  async function readDocument(target) {
    const validTarget = parseDocumentTarget(target);
    return runExclusive(async () => {
      await ensureMigrated();
      const entry = await readDocumentShard(validTarget);
      if (!entry) return null;
      assertSameBinding(entry.target.binding, validTarget.binding);
      return entry.value;
    });
  }

  /** @param {unknown} target @param {unknown} value */
  async function writeDocument(target, value) {
    const validTarget = parseDocumentTarget(target);
    const validValue = parseDocument(value);
    return runExclusive(async () => {
      await ensureMigrated();
      const existing = await readDocumentShard(validTarget);
      if (existing) assertSameBinding(existing.target.binding, validTarget.binding);
      await writeShard(SHARD_KIND.documents, [validTarget.documentKey], {
        version: SHARD_FORMAT_VERSION,
        kind: SHARD_KIND.documents,
        target: validTarget,
        value: validValue
      });
    });
  }

  /** @param {unknown} target */
  async function clearDocument(target) {
    const validTarget = parseDocumentTarget(target);
    return runExclusive(async () => {
      await ensureMigrated();
      const existing = await readDocumentShard(validTarget);
      if (!existing) return;
      assertSameBinding(existing.target.binding, validTarget.binding);
      await removeShard(SHARD_KIND.documents, [validTarget.documentKey]);
    });
  }

  return Object.freeze({
    read,
    write,
    clear,
    resolveClient,
    readTransportSecrets,
    writeTransportSecrets,
    clearTransportSecrets,
    readDocument,
    writeDocument,
    clearDocument,
    setClient,
    clearClient
  });
}

module.exports = {
  createCredentialVault
};
