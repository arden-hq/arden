const fs = require("node:fs/promises");
const path = require("node:path");
const { isRecord } = require("./unknown.cjs");
const { isMissingFile } = require("./errno-values.cjs");
const { parseJsonText } = require("./api-response.cjs");
const {
  CLIENT_IMPORT_FAILURE,
  CLIENT_IMPORT_STATUS,
  OAUTH_CLIENT_FIELDS
} = require("./oauth-client-values.cjs");

const GOOGLE_CLIENT_CONFIGURED_STATUS = Object.freeze({
  configured: "configured",
  blocked: "blocked"
});

/** @typedef {import("@arden-hq/protocol/google").GoogleOAuthClient} GoogleOAuthClient */

/** @param {unknown} value @returns {Readonly<GoogleOAuthClient> | null} */
function decodeGoogleOAuthClient(value) {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new TypeError("Google OAuth client resource must be an object");
  }
  const keys = Object.keys(value).sort();
  if (value.version !== 1 || !keys.every((key) => ["client", "version"].includes(key))) {
    throw new TypeError("Google OAuth client resource has invalid fields");
  }
  const client = value.client;
  if (client === null) return null;
  if (!isRecord(client) || Array.isArray(client)) {
    throw new TypeError("Google OAuth client must be an object");
  }
  const clientKeys = Object.keys(client).sort();
  if (!clientKeys.every((key) => OAUTH_CLIENT_FIELDS.includes(key))) {
    throw new TypeError("Google OAuth client has invalid fields");
  }
  if (
    typeof client.clientId !== "string" ||
    client.clientId.trim() !== client.clientId ||
    client.clientId.length === 0 ||
    client.clientId.length > 512
  )
    throw new TypeError("Google OAuth client id is invalid");
  if (
    client.clientSecret !== undefined &&
    (typeof client.clientSecret !== "string" ||
      client.clientSecret.trim() !== client.clientSecret ||
      client.clientSecret.length === 0 ||
      client.clientSecret.length > 512)
  )
    throw new TypeError("Google OAuth client secret is invalid");
  return Object.freeze({
    clientId: client.clientId,
    ...(client.clientSecret === undefined ? {} : { clientSecret: client.clientSecret })
  });
}

/** @param {{ isPackaged: unknown, resourcesPath: unknown, appRoot: unknown }} install */
async function loadGoogleOAuthClient({ isPackaged, resourcesPath, appRoot }) {
  if (typeof isPackaged !== "boolean") throw new TypeError("Packaged state is required");
  if (typeof resourcesPath !== "string" || !path.isAbsolute(resourcesPath)) {
    throw new TypeError("Resources path must be absolute");
  }
  if (typeof appRoot !== "string" || !path.isAbsolute(appRoot)) {
    throw new TypeError("App root must be absolute");
  }
  const filename = isPackaged
    ? path.join(resourcesPath, "google-oauth-client.json")
    : path.join(appRoot, "dist", "google-oauth-client.json");
  let raw;
  try {
    raw = await fs.readFile(filename, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
  return decodeGoogleOAuthClient(parseJsonText(raw));
}

/**
 * @param {{
 *   chooseFile: () => Promise<string | undefined>,
 *   decodeClient: (value: unknown) => import("@arden-hq/protocol/google").GoogleDesktopClientFile,
 *   configure: (client: { clientId: string, clientSecret: string }) => Promise<import("@arden-hq/protocol/google").GoogleClientConfigured>,
 * }} options
 */
async function importGoogleOAuthClient({ chooseFile, decodeClient, configure }) {
  const filename = await chooseFile();
  if (filename === undefined) return { status: CLIENT_IMPORT_STATUS.cancelled };
  /** @type {{ clientId: string, clientSecret: string }} */
  let client;
  try {
    const file = await fs.open(filename, "r");
    try {
      const buffer = Buffer.alloc(65_537);
      let bytesRead = 0;
      while (bytesRead < buffer.length) {
        const chunk = await file.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
        if (chunk.bytesRead === 0) break;
        bytesRead += chunk.bytesRead;
      }
      if (bytesRead > 65_536)
        return { status: CLIENT_IMPORT_STATUS.failed, reason: CLIENT_IMPORT_FAILURE.invalidFile };
      const downloaded = decodeClient(
        parseJsonText(buffer.subarray(0, bytesRead).toString("utf8"))
      );
      client = {
        clientId: downloaded.installed.client_id,
        clientSecret: downloaded.installed.client_secret
      };
    } finally {
      await file.close();
    }
  } catch {
    return { status: CLIENT_IMPORT_STATUS.failed, reason: CLIENT_IMPORT_FAILURE.invalidFile };
  }
  try {
    const receipt = await configure(client);
    if (receipt.status === GOOGLE_CLIENT_CONFIGURED_STATUS.blocked)
      return { status: CLIENT_IMPORT_STATUS.failed, reason: receipt.reason };
    return { status: CLIENT_IMPORT_STATUS.configured };
  } catch {
    return { status: CLIENT_IMPORT_STATUS.failed, reason: CLIENT_IMPORT_FAILURE.storage };
  }
}

module.exports = { loadGoogleOAuthClient, importGoogleOAuthClient };
