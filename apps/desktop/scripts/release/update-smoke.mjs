#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { appendFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";

const require = createRequire(import.meta.url);
const {
  releaseChannel,
  releaseFeedUrl,
  stagingFeedUrl
} = require("../../electron/release-channel.cjs");
const { errorText } = require("../../electron/unknown.cjs");

const APP = "/Applications/Arden.app";
const PROCESS_NAME = "Arden";
const BUNDLE_ID = "com.arden.desktop";

const VERSION_PARTS = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

export function compareVersions(left, right) {
  const parts = (version) => {
    const match = releaseChannel(version) === undefined ? null : VERSION_PARTS.exec(version);
    if (match === null) throw new Error(`Not an Arden release version: ${JSON.stringify(version)}`);
    const beta = match[4] === undefined ? Number.POSITIVE_INFINITY : Number(match[4]);
    return [Number(match[1]), Number(match[2]), Number(match[3]), beta];
  };
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

/**
 * The version a channel file (`<channel>-mac.yml`) offers and its arm64 zip,
 * the file electron-updater downloads on Apple Silicon.
 * @param {string} text
 */
export function feedRelease(text) {
  const document = parse(text);
  const version = document?.version;
  if (typeof version !== "string" || releaseChannel(version) === undefined) {
    throw new Error(`The channel file has no release version (got ${JSON.stringify(version)})`);
  }
  const files = Array.isArray(document.files) ? document.files : [];
  const zip = files.find(
    (file) =>
      typeof file?.url === "string" && file.url.endsWith(".zip") && file.url.includes("arm64")
  );
  if (zip === undefined || !Number.isSafeInteger(zip.size) || typeof zip.sha512 !== "string") {
    throw new Error(`The channel file for ${version} lists no arm64 zip with a size and sha512`);
  }
  return { version, zip: { name: path.basename(zip.url), size: zip.size, sha512: zip.sha512 } };
}

/**
 * @param {{ from: string, feedText: string, updateFeed?: string }} input
 */
export function smokePlan({ from, feedText, updateFeed }) {
  const channel = releaseChannel(from);
  if (channel === undefined) {
    throw new Error(`smoke-v${from}: FROM must be X.Y.Z or X.Y.Z-beta.N`);
  }
  const { version: to, zip } = feedRelease(feedText);
  const order = compareVersions(to, from);
  if (order === 0) {
    throw new Error(
      `The ${channel} feed still offers ${from}, the version this smoke starts from: publish a newer version first`
    );
  }
  if (order < 0) {
    throw new Error(`The ${channel} feed offers ${to}, older than ${from}: nothing to update to`);
  }
  return { from, to, channel, feedUrl: releaseFeedUrl(channel), updateFeed, zip };
}

/**
 * @param {{ to: string, live: { latest: string | undefined, beta: string | undefined } }} input
 */
export function stagedFrom({ to, live }) {
  if (releaseChannel(to) === "beta") return live.beta;
  if (live.latest !== undefined) return live.latest;
  return live.beta !== undefined && compareVersions(live.beta, to) < 0 ? live.beta : undefined;
}

/**
 * electron-updater's download folder on macOS: ~/Library/Caches/<updaterCacheDirName>/pending,
 * the name the build writes into Contents/Resources/app-update.yml.
 * @param {{ home: string, appUpdateYml: string }} input
 */
export function updaterPendingDir({ home, appUpdateYml }) {
  const name = parse(appUpdateYml)?.updaterCacheDirName;
  if (typeof name !== "string" || name === "" || name.includes("/") || name.startsWith(".")) {
    throw new Error(
      `app-update.yml has no usable updaterCacheDirName (got ${JSON.stringify(name)})`
    );
  }
  return path.join(home, "Library", "Caches", name, "pending");
}

/**
 * Where a download stands, from the pending folder's entries. electron-updater
 * writes `temp-<zip>` while downloading, renames it to `<zip>` and then writes
 * update-info.json naming it.
 * @param {{ entries: ReadonlyArray<{ name: string, size: number }>, zip: { name: string, size: number } }} input
 * @returns {{ state: "none" | "downloading" | "complete" | "wrong-size", bytes: number }}
 */
export function pendingDownload({ entries, zip }) {
  const done = entries.find((entry) => entry.name === zip.name);
  const info = entries.some((entry) => entry.name === "update-info.json");
  if (done !== undefined && info) {
    return { state: done.size === zip.size ? "complete" : "wrong-size", bytes: done.size };
  }
  const partial = entries.find((entry) => entry.name === `temp-${zip.name}`) ?? done;
  return partial === undefined
    ? { state: "none", bytes: 0 }
    : { state: "downloading", bytes: partial.size };
}

/**
 * @param {{ logText: string, version: string, since: string }} input
 */
export function daemonReady({ logText, version, since }) {
  const after = Date.parse(since);
  return logText.split("\n").some((line) => {
    if (!line.trim().startsWith("{")) return false;
    try {
      const record = JSON.parse(line);
      return (
        record.source === "supervisor" &&
        record.event === "ready" &&
        record.appVersion === version &&
        Date.parse(record.timestamp) >= after
      );
    } catch {
      return false;
    }
  });
}

/** @param {{ plan: { from: string, to: string } | null, stages: ReadonlyArray<{ name: string, ok: boolean, detail: string }> }} input */
function renderSummary({ plan, stages }) {
  const lines = [
    `## Update smoke: ${plan === null ? "no plan" : `${plan.from} → ${plan.to}`}`,
    "",
    "| Stage | Result | Detail |",
    "| --- | --- | --- |"
  ];
  for (const stage of stages) {
    const detail = stage.detail.replaceAll("|", "\\|").replaceAll("\n", " ");
    lines.push(`| ${stage.name} | ${stage.ok ? "pass" : "FAIL"} | ${detail} |`);
  }
  if (stages.length === 0) lines.push("| (none) | FAIL | no stage ran |");
  return `${lines.join("\n")}\n`;
}

const smokeDir =
  process.env.SMOKE_DIR ?? path.join(process.env.RUNNER_TEMP ?? tmpdir(), "update-smoke");
const planFile = path.join(smokeDir, "plan.json");
const stagesFile = path.join(smokeDir, "stages.json");
const logsDir = path.join(smokeDir, "logs");
const screensDir = path.join(smokeDir, "screens");
const home = homedir();
const dataRoot = path.join(home, ".arden");
const serverLog = path.join(dataRoot, "logs", "server.jsonl");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) =>
  console.log(`[update-smoke ${new Date().toISOString().slice(11, 19)}] ${message}`);

function capture(command, args) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}
function attempt(command, args, options) {
  return spawnSync(command, args, options);
}
function run(command, args) {
  execFileSync(command, args, { stdio: "inherit" });
}

async function readPlan() {
  return JSON.parse(await readFile(planFile, "utf8"));
}

async function recordStage(name, ok, detail) {
  const stages = existsSync(stagesFile) ? JSON.parse(await readFile(stagesFile, "utf8")) : [];
  stages.push({ name, ok, detail });
  await writeFile(stagesFile, `${JSON.stringify(stages, null, 2)}\n`);
}

async function stage(name, body) {
  await mkdir(smokeDir, { recursive: true });
  try {
    const detail = await body();
    await recordStage(name, true, detail);
    log(`${name}: pass — ${detail}`);
  } catch (error) {
    const detail = errorText(error);
    await recordStage(name, false, detail);
    console.error(`::error title=update smoke: ${name}::${detail}`);
    process.exitCode = 1;
  } finally {
    await screenshot(name);
  }
}

async function screenshot(name) {
  await mkdir(screensDir, { recursive: true });
  const file = path.join(screensDir, `${Date.now()}-${name}.png`);
  // Best effort: a runner without Screen Recording access gets the wallpaper or nothing.
  const result = attempt("screencapture", ["-x", file], { stdio: "ignore", timeout: 20_000 });
  if (result.status !== 0) log(`screenshot ${name} failed`);
}

function bundleVersion(app = APP) {
  return capture("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleShortVersionString",
    `${app}/Contents/Info.plist`
  ]);
}

function verifyApp(app, version) {
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  const gatekeeper = attempt("spctl", ["-a", "-vv", "-t", "execute", app], { encoding: "utf8" });
  const verdict = `${gatekeeper.stdout}${gatekeeper.stderr}`.trim();
  log(verdict);
  if (gatekeeper.status !== 0 || !verdict.includes("Notarized Developer ID")) {
    throw new Error(`Gatekeeper rejects ${app}: ${verdict}`);
  }
  const actual = bundleVersion(app);
  if (actual !== version) throw new Error(`${app} is ${actual}, expected ${version}`);
}

function appRunning() {
  return attempt("pgrep", ["-x", PROCESS_NAME], { stdio: "ignore" }).status === 0;
}
function shipItRunning() {
  return attempt("pgrep", ["-x", "ShipIt"], { stdio: "ignore" }).status === 0;
}

async function launch(label, updateFeed) {
  await mkdir(logsDir, { recursive: true });
  const since = new Date().toISOString();
  const feed =
    updateFeed === undefined
      ? []
      : ["--env", `ARDEN_UPDATE_FEED=${updateFeed}`, "--env", "ARDEN_UPDATE_FEED_ALLOW=1"];
  run("open", [
    ...feed,
    "-a",
    APP,
    "--stdout",
    path.join(logsDir, `main-${label}.out.log`),
    "--stderr",
    path.join(logsDir, `main-${label}.err.log`)
  ]);
  return since;
}

async function waitFor(what, timeoutMs, probe, intervalMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await probe();
    if (result) return result;
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
    await sleep(intervalMs);
  }
}

async function waitForDaemon(version, since, timeoutMs) {
  await waitFor(`the ${version} server to report ready in ${serverLog}`, timeoutMs, async () => {
    if (!appRunning()) throw new Error("Arden exited while its server was starting");
    const logText = await readFile(serverLog, "utf8").catch(() => "");
    return daemonReady({ logText, version, since });
  });
}

async function pendingDir() {
  const appUpdateYml = await readFile(`${APP}/Contents/Resources/app-update.yml`, "utf8");
  return updaterPendingDir({ home, appUpdateYml });
}

async function sha512(file) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("base64");
}

async function fetchChannelFile(url) {
  const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`GET ${url}: ${response.status}`);
  return response.text();
}

async function savePlan(plan) {
  await writeFile(planFile, `${JSON.stringify(plan, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `from=${plan.from}\nto=${plan.to}\nchannel=${plan.channel}\n`
    );
  }
}

async function planCommand(from) {
  await stage("plan", async () => {
    const channel = releaseChannel(from ?? "");
    if (channel === undefined)
      throw new Error(`FROM must be X.Y.Z or X.Y.Z-beta.N (got ${JSON.stringify(from)})`);
    const url = `${releaseFeedUrl(channel)}${channel}-mac.yml`;
    const feedText = await fetchChannelFile(url);
    if (feedText === undefined) throw new Error(`GET ${url}: 404`);
    const plan = smokePlan({ from, feedText });
    await savePlan(plan);
    return `${plan.channel} feed offers ${plan.to} (${plan.zip.name}, ${plan.zip.size} bytes)`;
  });
}

async function planStagedCommand(to) {
  await stage("plan", async () => {
    if (releaseChannel(to ?? "") === undefined)
      throw new Error(`TO must be X.Y.Z or X.Y.Z-beta.N (got ${JSON.stringify(to)})`);
    const liveVersion = async (channel) => {
      const text = await fetchChannelFile(`${releaseFeedUrl(channel)}${channel}-mac.yml`);
      return text === undefined ? undefined : feedRelease(text).version;
    };
    const from = stagedFrom({
      to,
      live: { latest: await liveVersion("latest"), beta: await liveVersion("beta") }
    });
    if (from === undefined) {
      console.log(`::warning title=update smoke::No live version to update to ${to} from`);
      return `nothing live updates to ${to}: smoke skipped`;
    }
    const channel = releaseChannel(from);
    const updateFeed = stagingFeedUrl(to);
    const url = `${updateFeed}${channel}-mac.yml`;
    const staged = await fetchChannelFile(url);
    if (staged === undefined) throw new Error(`GET ${url}: 404 (is ${to} staged?)`);
    const plan = smokePlan({ from, feedText: staged, updateFeed });
    if (plan.to !== to) throw new Error(`${url} names ${plan.to}, not ${to}`);
    await savePlan(plan);
    return `live ${plan.channel} is ${plan.from}; staged ${plan.to} (${plan.zip.name}, ${plan.zip.size} bytes)`;
  });
}

async function installCommand() {
  await stage("install FROM", async () => {
    const plan = await readPlan();
    if (existsSync(APP) || existsSync(dataRoot)) {
      throw new Error(`${APP} or ${dataRoot} already exists: this smoke needs a clean Mac`);
    }
    const dmg = path.join(smokeDir, `Arden-${plan.from}-arm64.dmg`);
    const url = `${plan.feedUrl}Arden-${plan.from}-arm64.dmg`;
    log(`downloading ${url}`);
    run("curl", ["-fL", "--retry", "3", "--no-progress-meter", "-o", dmg, url]);
    const mount = path.join(smokeDir, "dmg");
    await mkdir(mount, { recursive: true });
    run("hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount, dmg]);
    try {
      verifyApp(path.join(mount, "Arden.app"), plan.from);
      run("ditto", [path.join(mount, "Arden.app"), APP]);
    } finally {
      attempt("hdiutil", ["detach", mount, "-force"], { stdio: "inherit" });
    }
    verifyApp(APP, plan.from);
    return `${plan.from} installed in /Applications; signature, notarization and Gatekeeper pass`;
  });
}

async function awaitDownloadCommand() {
  await stage("download TO", async () => {
    const plan = await readPlan();
    const since = await launch("from", plan.updateFeed);
    await waitForDaemon(plan.from, since, 3 * 60_000);
    log(`${plan.from} is running with its server ready; the updater checks 15 s after launch`);
    const pending = await pendingDir();
    let last = -1;
    const status = await waitFor(`${plan.zip.name} in ${pending}`, 15 * 60_000, async () => {
      if (!appRunning()) throw new Error("Arden exited while downloading the update");
      const names = await readdir(pending).catch(() => []);
      const sized = await Promise.all(
        names.map((name) =>
          stat(path.join(pending, name)).then(
            (file) => ({ name, size: file.size }),
            () => null
          )
        )
      );
      const entries = sized.filter((entry) => entry !== null);
      const now = pendingDownload({ entries, zip: plan.zip });
      if (now.bytes !== last) {
        log(`${now.state}: ${now.bytes} / ${plan.zip.size} bytes`);
        last = now.bytes;
      }
      if (now.state === "wrong-size")
        throw new Error(`${plan.zip.name} is ${now.bytes} bytes, the feed says ${plan.zip.size}`);
      return now.state === "complete" ? now : null;
    });
    const digest = await sha512(path.join(pending, plan.zip.name));
    if (digest !== plan.zip.sha512)
      throw new Error(`${plan.zip.name} sha512 does not match the feed`);
    await sleep(10_000);
    return `${plan.zip.name} downloaded (${status.bytes} bytes, sha512 matches the feed)`;
  });
}

async function quitInstallCommand() {
  await stage("quit installs TO", async () => {
    const plan = await readPlan();
    if (!appRunning()) throw new Error("Arden is not running");
    // An Apple Event quit, like Arden › Quit: the quit finds work idle and hands the update to Squirrel.
    const quit = attempt("osascript", ["-e", `quit app "${PROCESS_NAME}"`], {
      encoding: "utf8",
      timeout: 60_000
    });
    if (quit.status !== 0) log(`osascript quit: status ${quit.status} ${quit.stderr ?? ""}`.trim());
    await waitFor(
      "Arden to exit (a 'Quit Arden?' dialog means the quit did not find work idle)",
      3 * 60_000,
      () => !appRunning(),
      2_000
    );
    log("Arden exited; waiting for ShipIt to replace the bundle");
    await waitFor(`${APP} to become ${plan.to}`, 5 * 60_000, () => {
      let version;
      try {
        version = bundleVersion();
      } catch {
        version = "(being replaced)";
      }
      return version === plan.to && !shipItRunning();
    });
    verifyApp(APP, plan.to);
    return `${APP} is ${plan.to}; signature, notarization and Gatekeeper pass`;
  });
}

async function relaunchCommand() {
  await stage("TO starts over FROM's data", async () => {
    const plan = await readPlan();
    const since = await launch("to");
    await waitForDaemon(plan.to, since, 3 * 60_000);
    await sleep(40_000);
    if (!appRunning()) throw new Error("Arden exited after its server started");
    const record = JSON.parse(await readFile(path.join(dataRoot, "app-version.json"), "utf8"));
    if (record.version !== plan.to) {
      throw new Error(`app-version.json records ${record.version}, expected ${plan.to}`);
    }
    await screenshot("to-running");
    attempt("osascript", ["-e", `quit app "${PROCESS_NAME}"`], {
      stdio: "inherit",
      timeout: 60_000
    });
    await waitFor("Arden to quit", 2 * 60_000, () => !appRunning(), 2_000);
    return `${plan.to} running 40 s after its server reported ready; app-version.json records ${plan.to}`;
  });
}

async function collectCommand() {
  await mkdir(logsDir, { recursive: true });
  const sources = [
    [path.join(dataRoot, "logs"), "arden-logs"],
    [path.join(dataRoot, "app-version.json"), "app-version.json"],
    [path.join(home, "Library", "Logs", "Arden"), "Library-Logs-Arden"],
    [path.join(home, "Library", "Caches", `${BUNDLE_ID}.ShipIt`), "ShipIt"]
  ];
  try {
    const pending = await pendingDir();
    sources.push([path.join(pending, "update-info.json"), "update-info.json"]);
  } catch {}
  for (const [source, name] of sources) {
    if (!existsSync(source)) continue;
    await cp(source, path.join(logsDir, name), {
      recursive: true,
      // The ShipIt folder also holds the staged app; only its logs and state are wanted.
      filter: (file) => !file.includes(".app") && !file.endsWith(".zip")
    }).catch((error) => log(`copy ${source}: ${error.message}`));
  }
  const reports = path.join(home, "Library", "Logs", "DiagnosticReports");
  for (const name of await readdir(reports).catch(() => [])) {
    if (/^(Arden|ShipIt)/.test(name)) await cp(path.join(reports, name), path.join(logsDir, name));
  }
  const shipItLog = attempt(
    "log",
    ["show", "--last", "1h", "--style", "compact", "--predicate", 'process == "ShipIt"'],
    {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    }
  );
  await writeFile(
    path.join(logsDir, "unified-ShipIt.log"),
    `${shipItLog.stdout ?? ""}${shipItLog.stderr ?? ""}`
  );
  await rm(path.join(smokeDir, "dmg"), { recursive: true, force: true });
}

async function summaryCommand() {
  const plan = existsSync(planFile) ? await readPlan() : null;
  const stages = existsSync(stagesFile) ? JSON.parse(await readFile(stagesFile, "utf8")) : [];
  const markdown = renderSummary({ plan, stages });
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
}

async function main(args) {
  const [command, value] = args;
  switch (command) {
    case "plan":
      return planCommand(value);
    case "plan-staged":
      return planStagedCommand(value);
    case "install":
      return installCommand();
    case "await-download":
      return awaitDownloadCommand();
    case "quit-install":
      return quitInstallCommand();
    case "relaunch":
      return relaunchCommand();
    case "collect":
      return collectCommand();
    case "summary":
      return summaryCommand();
    default:
      console.error(
        `Usage: update-smoke.mjs plan <from-version> | plan-staged <to-version> | install | await-download | quit-install | relaunch | collect | summary`
      );
      process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.platform !== "darwin") {
    console.error("The update smoke runs on macOS only");
    process.exit(1);
  }
  main(process.argv.slice(2)).catch((error) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
