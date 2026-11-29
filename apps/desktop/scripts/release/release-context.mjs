import { realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

export const bucket = "arden-releases";

export const r2Endpoint = "https://b146979a7460f9a43e40a3ef9e10faa5.r2.cloudflarestorage.com";

export const team = "95656N7448";

export const signingName = `Timur Ganiev (${team})`;

export const identity = `Developer ID Application: ${signingName}`;

export function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: repository, stdio: "inherit", ...options });
}

export function capture(command, args, options = {}) {
  return run(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options
  }).trim();
}

const require = createRequire(import.meta.url);

export const { releaseChannel, releaseFeedUrl } = require("../../electron/release-channel.cjs");

export const { KEYCHAIN_ACCESS_GROUP } = require("../../electron/browser-passkeys.cjs");

export const {
  finishedReleaseNotes,
  parseReleaseNotes,
  releaseNotesBody,
  releaseNotesFile,
  releaseNotesProblem
} = require("../../electron/release-notes.cjs");

export const NOTARIZATION = Object.freeze({
  stapledAndAssessed: "stapled-and-assessed"
});

export const NOTARY_AUTH_KIND = Object.freeze({ profile: "profile" });

export const PUBLISH_STEP_KIND = Object.freeze({ copy: "copy", verify: "verify" });

export const RELEASE_FILE_NAME = Object.freeze({
  license: "LICENSE",
  checksums: "SHA256SUMS"
});

export function builderYaml(desktop) {
  const builder = realpathSync(
    createRequire(path.join(desktop, "package.json")).resolve("electron-builder/package.json")
  );
  const library = createRequire(builder).resolve("app-builder-lib/package.json");
  return createRequire(library)("js-yaml");
}

export const stableDmg = "Arden-latest-arm64.dmg";

export const cacheControl = {
  immutable: "public, max-age=31536000, immutable",
  revalidate: "no-cache"
};
