import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { decodeGoogleOAuthClient } = require("../electron/google-oauth-client.cjs");
const resourcePath = path.join(desktopRoot, "dist", "google-oauth-client.json");
const resource = JSON.parse(await readFile(resourcePath, "utf8"));

decodeGoogleOAuthClient(resource);
