import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(desktopRoot, "dist", "google-oauth-client.json");
const clientId = "397652915889-f6clacrr8nrt3l97ip86d8ksffhebbkr.apps.googleusercontent.com";
const localClientPath =
  process.env.ARDEN_GOOGLE_OAUTH_CLIENT_FILE ??
  path.join(homedir(), ".arden", "google-oauth-client.json");
const exact = (value, name) => {
  if (value.trim() !== value || value.length === 0 || value.length > 512) {
    throw new Error(`${name} must be an exact non-empty string`);
  }
  return value;
};

const readLocalClientSecret = async () => {
  let raw;
  try {
    raw = await readFile(localClientPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
  const value = JSON.parse(raw);
  if (
    value?.version !== 1 ||
    value?.client?.clientId !== clientId ||
    typeof value?.client?.clientSecret !== "string"
  ) {
    throw new Error("Local Google OAuth client is invalid");
  }
  return exact(value.client.clientSecret, "Google OAuth client secret");
};

const clientSecret =
  process.env.ARDEN_GOOGLE_OAUTH_CLIENT_SECRET === undefined
    ? await readLocalClientSecret()
    : exact(process.env.ARDEN_GOOGLE_OAUTH_CLIENT_SECRET, "Google OAuth client secret");
const document = {
  version: 1,
  client:
    clientSecret === undefined
      ? null
      : {
          clientId: exact(clientId, "Google OAuth client ID"),
          clientSecret
        }
};

await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
