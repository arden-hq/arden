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

/** @param {unknown} value @returns {{ clientId: string, clientSecret: string }} */
function decodeMcpOAuthClient(value) {
  if (
    !isRecord(value) ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== OAUTH_CLIENT_FIELDS.join(",") ||
    typeof value.clientId !== "string" ||
    typeof value.clientSecret !== "string" ||
    value.clientId.trim() !== value.clientId ||
    value.clientId.length < 1 ||
    value.clientId.length > 8192 ||
    value.clientSecret.trim() !== value.clientSecret ||
    value.clientSecret.length < 1 ||
    value.clientSecret.length > 16384
  ) {
    throw new TypeError("Invalid OAuth app credentials");
  }
  return { clientId: value.clientId, clientSecret: value.clientSecret };
}

/** @param {string} filename */
async function readMcpOAuthClient(filename) {
  const file = await fs.open(filename, "r");
  try {
    const buffer = Buffer.alloc(32769);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const chunk = await file.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (chunk.bytesRead === 0) break;
      bytesRead += chunk.bytesRead;
    }
    if (bytesRead > 32768) throw new TypeError("OAuth client file is too large");
    return decodeMcpOAuthClient(parseJsonText(buffer.subarray(0, bytesRead).toString("utf8")));
  } finally {
    await file.close();
  }
}

/** @param {{ isPackaged: boolean, resourcesPath: string, appRoot: string, preset?: "slack" | "github" }} install */
async function loadMcpOAuthClient({ isPackaged, resourcesPath, appRoot, preset = "slack" }) {
  const filename = isPackaged
    ? path.join(resourcesPath, `${preset}-oauth-client.json`)
    : path.join(appRoot, "dist", `${preset}-oauth-client.json`);
  try {
    const value = parseJsonText(await fs.readFile(filename, "utf8"));
    return value === null ? null : decodeMcpOAuthClient(value);
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

/**
 * @param {ReturnType<typeof import("./credential-vault.cjs").createCredentialVault>} vault
 * @param {{ clientId: string, clientSecret: string } | null} bundled
 * @param {{ clientIdReference: string, clientSecretReference: string }} appReference
 */
function withMcpOAuthClient(vault, bundled, appReference) {
  return {
    ...vault,
    /** @param {unknown} reference */
    resolveClient: async (reference) => {
      const custom = await vault.resolveClient(reference);
      if (custom !== null) return custom;
      return isRecord(reference) &&
        reference.clientIdReference === appReference.clientIdReference &&
        reference.clientSecretReference === appReference.clientSecretReference
        ? bundled
        : null;
    }
  };
}

/**
 * @param {{
 * chooseFile: () => Promise<string | undefined>,
 * retireConnection: () => Promise<boolean>,
 * save: (client: { clientId: string, clientSecret: string }) => Promise<void>
 * }} options
 */
async function importMcpOAuthClient({ chooseFile, retireConnection, save }) {
  const filename = await chooseFile();
  if (filename === undefined) return { status: CLIENT_IMPORT_STATUS.cancelled };
  let client;
  try {
    client = await readMcpOAuthClient(filename);
  } catch {
    return { status: CLIENT_IMPORT_STATUS.failed, reason: CLIENT_IMPORT_FAILURE.invalidFile };
  }
  try {
    if (!(await retireConnection())) return { status: CLIENT_IMPORT_STATUS.cancelled };
    await save(client);
    return { status: CLIENT_IMPORT_STATUS.configured };
  } catch {
    return { status: CLIENT_IMPORT_STATUS.failed, reason: CLIENT_IMPORT_FAILURE.storage };
  }
}

module.exports = {
  decodeMcpOAuthClient,
  importMcpOAuthClient,
  loadMcpOAuthApps,
  withMcpOAuthApps
};

/** @param {{ isPackaged: boolean, resourcesPath: string, appRoot: string }} install */
async function loadMcpOAuthApps(install) {
  const { mcpOAuthClientReferences } = await import("@arden-hq/protocol/mcp");
  const [slack, github] = await Promise.all([
    loadMcpOAuthClient({ ...install, preset: "slack" }),
    loadMcpOAuthClient({ ...install, preset: "github" })
  ]);
  return {
    slack: { reference: mcpOAuthClientReferences.slack, bundled: slack },
    github: { reference: mcpOAuthClientReferences.github, bundled: github }
  };
}
/**
 * @param {ReturnType<typeof import("./credential-vault.cjs").createCredentialVault>} vault
 * @param {Awaited<ReturnType<typeof loadMcpOAuthApps>>} apps
 */
function withMcpOAuthApps(vault, apps) {
  return withMcpOAuthClient(
    withMcpOAuthClient(vault, apps.github.bundled, apps.github.reference),
    apps.slack.bundled,
    apps.slack.reference
  );
}
