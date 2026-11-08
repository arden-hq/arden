const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { ipcContract, defineHandlers, mainFrameTrust } = require("./ipc-contract.cjs");
const { errorCode } = require("./unknown.cjs");

/** DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw 32-byte key follows. */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const LABELS = { feedback: "arden-feedback-v1\n", agent: "arden-agent-v1\n" };

/** @typedef {{ publicKey: string, createdAt: string }} IdentityStatus */

/** @param {string} directory */
function createIdentity(directory) {
  const privateFile = path.join(directory, "private-key.pem");
  const publicFile = path.join(directory, "public-key.json");

  /** @returns {Promise<IdentityStatus | null>} */
  async function status() {
    try {
      const value = JSON.parse(await fs.readFile(publicFile, "utf8"));
      await fs.access(privateFile);
      return typeof value?.publicKey === "string" && typeof value?.createdAt === "string"
        ? { publicKey: value.publicKey, createdAt: value.createdAt }
        : null;
    } catch (error) {
      if (errorCode(error) === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async function create() {
    const existing = await status();
    if (existing) return existing;
    const pair = crypto.generateKeyPairSync("ed25519");
    const raw = pair.publicKey.export({ format: "der", type: "spki" }).subarray(SPKI_PREFIX.length);
    const value = { publicKey: raw.toString("base64url"), createdAt: new Date().toISOString() };
    await fs.mkdir(directory, { recursive: true });
    await fs.chmod(directory, 0o700);
    await fs.writeFile(privateFile, pair.privateKey.export({ format: "pem", type: "pkcs8" }), {
      mode: 0o600
    });
    await fs.writeFile(publicFile, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    return value;
  }

  async function remove() {
    await fs.rm(privateFile, { force: true });
    await fs.rm(publicFile, { force: true });
    return null;
  }

  /**
   * @param {string} body @param {keyof typeof LABELS} [purpose]
   * @returns {Promise<Record<string, string>>}
   */
  async function sign(body, purpose = "feedback") {
    try {
      const current = await status();
      if (!current) return {};
      const key = crypto.createPrivateKey(await fs.readFile(privateFile, "utf8"));
      const digest = crypto.createHash("sha256").update(body).digest("hex");
      const signature = crypto.sign(null, Buffer.from(LABELS[purpose] + digest), key);
      return {
        "X-Arden-Key": current.publicKey,
        "X-Arden-Signature": signature.toString("base64url")
      };
    } catch {
      return {};
    }
  }

  return { status, create, remove, sign };
}

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   isTrustedSender: (event: import("electron").IpcMainInvokeEvent) => boolean,
 *   directory: string
 * }} options
 */
function registerIdentity({ ipcMain, isTrustedSender, directory }) {
  const identity = createIdentity(directory);
  defineHandlers(
    ipcMain,
    ipcContract.identity,
    {
      status: () => identity.status(),
      create: () => identity.create(),
      remove: () => identity.remove()
    },
    mainFrameTrust(isTrustedSender)
  );
  return identity;
}

module.exports = { registerIdentity };
