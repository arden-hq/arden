import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readJsonFile } from "../../../tooling/json-edge.mjs";
import errno from "../electron/errno-values.cjs";

const { isMissingFile } = errno;

const GITHUB_CLIENT_ID = "Iv23liojsX9oP2HR2FxY";

const require = createRequire(import.meta.url);
const { decodeMcpOAuthClient } = require("../electron/mcp-oauth-client.cjs");
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const filename =
  process.env.ARDEN_GITHUB_OAUTH_CLIENT_FILE ??
  path.join(homedir(), ".arden", "github-oauth-client.json");
let client = null;
try {
  client = decodeMcpOAuthClient(await readJsonFile(filename));
  if (client.clientId !== GITHUB_CLIENT_ID)
    throw new Error("The packaged GitHub client must belong to Arden’s app");
} catch (error) {
  if (!isMissingFile(error)) throw error;
  if (process.argv.includes("--required"))
    throw new Error("Release requires Arden’s Github app credentials");
}
await mkdir(path.join(desktop, "dist"), { recursive: true });
await writeFile(
  path.join(desktop, "dist", "github-oauth-client.json"),
  `${JSON.stringify(client)}\n`,
  { mode: 0o600 }
);
