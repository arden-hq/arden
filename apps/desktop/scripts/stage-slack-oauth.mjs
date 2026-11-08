import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { decodeMcpOAuthClient } = require("../electron/mcp-oauth-client.cjs");
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const filename =
  process.env.ARDEN_SLACK_OAUTH_CLIENT_FILE ??
  path.join(homedir(), ".arden", "slack-oauth-client.json");
let client = null;
try {
  client = decodeMcpOAuthClient(JSON.parse(await readFile(filename, "utf8")));
  if (client.clientId !== "11917725379264.12303676142404")
    throw new Error("The packaged Slack client must belong to Arden’s app");
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  if (process.argv.includes("--required"))
    throw new Error("Release requires Arden’s Slack app credentials");
}
await mkdir(path.join(desktop, "dist"), { recursive: true });
await writeFile(
  path.join(desktop, "dist", "slack-oauth-client.json"),
  `${JSON.stringify(client)}\n`,
  { mode: 0o600 }
);
