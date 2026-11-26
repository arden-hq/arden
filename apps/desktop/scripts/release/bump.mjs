import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { releaseNotesRefusal } from "./release.mjs";
import { parseJson } from "../../../../tooling/json-edge.mjs";

const require = createRequire(import.meta.url);
const { releaseChannel } = require("../../electron/release-channel.cjs");
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const packageFile = path.join(repository, "apps/desktop/package.json");
const lockFile = path.join(repository, "bun.lock");

const git = (args) =>
  execFileSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"]
  });

const version = process.argv[2];
if (version === undefined || releaseChannel(version) === undefined) {
  console.error("Usage: bump.mjs X.Y.Z | X.Y.Z-beta.N");
  process.exit(1);
}
const tag = `v${version}`;
if (git(["tag", "--list", tag]).trim() !== "") {
  console.error(`${tag} already exists`);
  process.exit(1);
}
const notesProblem = await releaseNotesRefusal(version);
if (notesProblem !== undefined) {
  console.error(notesProblem);
  process.exit(1);
}
const pkg = await readFile(packageFile, "utf8");
const current = parseJson(pkg).version;
if (current === version) {
  console.error(`apps/desktop is already ${version}`);
  process.exit(1);
}
const lock = await readFile(lockFile, "utf8");
const lockEntry = `"name": "arden-desktop",\n      "version": "${current}",`;
if (!lock.includes(lockEntry)) {
  console.error(
    "bun.lock has no arden-desktop entry at the current version; run bun install first"
  );
  process.exit(1);
}
await writeFile(packageFile, pkg.replace(`"version": "${current}"`, `"version": "${version}"`));
await writeFile(
  lockFile,
  lock.replace(lockEntry, `"name": "arden-desktop",\n      "version": "${version}",`)
);
git(["commit", "-m", `release: ${tag}`, "--", "apps/desktop/package.json", "bun.lock"]);
git(["tag", "-a", tag, "-m", `Arden ${version}`]);
console.log(`Committed and tagged ${tag}.`);
