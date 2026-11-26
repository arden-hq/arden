import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compareVersions } from "./update-smoke-plan.mjs";
import { parseJson, readJsonFile } from "../../../../tooling/json-edge.mjs";

const PATCH_LEVEL = "patch";
const RELEASE_BRANCH = "main";
const CONFIRM_ANSWER = "y";

const require = createRequire(import.meta.url);
const { releaseChannel } = require("../../electron/release-channel.cjs");
const { errorText } = require("../../electron/unknown.cjs");
const { releaseNotesFile, releaseNotesProblem } = require("../../electron/release-notes.cjs");

const LEVELS = ["patch", "minor", "major"];

/**
 * @param {ReadonlyArray<string>} labels
 * @returns {"major" | "minor" | "patch"}
 */
export function releaseLevel(labels) {
  const levels = labels.map((label) => LEVELS.indexOf(/^release: (\w+)$/.exec(label)?.[1] ?? ""));
  return LEVELS[Math.max(0, ...levels)];
}

/**
 * @param {{ current: string, requested: string | undefined, labels: ReadonlyArray<string> }} input
 */
export function nextVersion({ current, requested, labels }) {
  if (requested !== undefined) {
    if (releaseChannel(requested) === undefined)
      throw new Error(`Version must be X.Y.Z or X.Y.Z-beta.N (got ${JSON.stringify(requested)})`);
    if (compareVersions(requested, current) <= 0)
      throw new Error(`${requested} is not newer than the current ${current}`);
    return requested;
  }
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(current);
  if (match === null || releaseChannel(current) === undefined)
    throw new Error(`apps/desktop is at ${current}, not a release version`);
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const beta = match[4] === undefined ? undefined : Number(match[4]);
  const level = releaseLevel(labels);
  if (beta !== undefined && level === PATCH_LEVEL)
    return `${major}.${minor}.${patch}-beta.${beta + 1}`;
  const bumped = {
    major: `${major + 1}.0.0`,
    minor: `${major}.${minor + 1}.0`,
    patch: `${major}.${minor}.${patch + 1}`
  };
  const base = bumped[level];
  return beta === undefined ? base : `${base}-beta.1`;
}

/**
 * @param {{ prs: ReadonlyArray<{ mergedAt: string, labels: ReadonlyArray<{ name: string }> }>, since: string }} input
 */
export function labelsSince({ prs, since }) {
  const after = Date.parse(since);
  return prs
    .filter((pr) => Date.parse(pr.mergedAt) > after)
    .flatMap((pr) => pr.labels.map((label) => label.name));
}

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const run = (command, args) =>
  execFileSync(command, args, {
    cwd: repository,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"]
  }).trim();

/**
 * @param {string} version
 */
export async function releaseNotesRefusal(version) {
  const file = releaseNotesFile(version);
  const text = await readFile(path.join(repository, file), "utf8").catch(() => undefined);
  const tracked =
    run("git", ["ls-files", "--", file]) !== "" &&
    run("git", ["status", "--porcelain", "--", file]) === "";
  return releaseNotesProblem({ version, text, tracked });
}

function refuse(message) {
  console.error(message);
  process.exit(1);
}

function mergedLabels(current) {
  const tag = `v${current}`;
  if (run("git", ["tag", "--list", tag]) === "") return [];
  const since = run("git", ["log", "-1", "--format=%cI", tag]);
  let json;
  try {
    json = run("gh", [
      "pr",
      "list",
      "--state",
      "merged",
      "--base",
      "main",
      "--search",
      `merged:>=${since.slice(0, 10)}`,
      "--json",
      "mergedAt,labels",
      "--limit",
      "500"
    ]);
  } catch {
    refuse(
      "Reading merged PR labels needs the gh CLI signed in (gh auth login), or pass a version: just release X.Y.Z"
    );
  }
  return labelsSince({ prs: parseJson(json), since });
}

async function main(requested) {
  if (run("git", ["rev-parse", "--abbrev-ref", "HEAD"]) !== RELEASE_BRANCH)
    refuse("Release from main.");
  if (run("git", ["status", "--porcelain", "--untracked-files=no"]) !== "")
    refuse("Tracked files have changes; commit or stash them first.");
  run("git", ["fetch", "--quiet", "--tags", "origin", "main"]);
  try {
    run("git", ["merge-base", "--is-ancestor", "origin/main", "HEAD"]);
  } catch {
    refuse("main is behind origin/main; pull first.");
  }
  const pkg = await readJsonFile(path.join(repository, "apps/desktop/package.json"));
  const current = pkg.version;
  const labels = requested === undefined ? mergedLabels(current) : [];
  const version = nextVersion({ current, requested, labels });
  const tag = `v${version}`;
  if (run("git", ["tag", "--list", tag]) !== "") refuse(`${tag} already exists.`);
  const notesProblem = await releaseNotesRefusal(version);
  if (notesProblem !== undefined) refuse(notesProblem);

  const why =
    requested === undefined ? ` (${releaseLevel(labels)}, from ${labels.length} PR labels)` : "";
  console.log(`Release ${current} → ${version}${why}.`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`Commit, tag and push main + ${tag}? [y/N] `);
  prompt.close();
  if (answer.trim().toLowerCase() !== CONFIRM_ANSWER) refuse("Nothing released.");

  execFileSync("node", [path.join(repository, "apps/desktop/scripts/release/bump.mjs"), version], {
    cwd: repository,
    stdio: "inherit"
  });
  execFileSync("git", ["push", "--atomic", "origin", "main", tag], {
    cwd: repository,
    stdio: "inherit"
  });
  console.log(`
Pushed main and ${tag}. CI (Actions → Release) now builds, signs and notarizes it, stages it,
updates the live version to it on a clean Mac, and publishes it only if that passes.
Roll back with: just release-rollback <previous version>`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv[2] || undefined).catch((error) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
