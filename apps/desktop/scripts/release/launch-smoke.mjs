#!/usr/bin/env node
// Installs the app `just package-mac-arm64` built and checks that it starts: its server reports
// ready for this version, and the app is still running 20 seconds later. It then quits the app.
// The update smoke tests a published build at release time; this one tests what main would
// package today (the Packaged launch workflow, nightly). It needs a Mac with no Arden data, so it
// refuses to run where Arden is installed or ~/.arden exists: never on a developer's machine.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { daemonReady } from "./update-smoke.mjs";

const { errorText } = createRequire(import.meta.url)("../../electron/unknown.cjs");

const PROCESS_NAME = "Arden";
const desktop = path.resolve(import.meta.dirname, "../..");
const built = path.join(desktop, "release/mac-arm64/Arden.app");
// Outside Applications the app first asks to be moved there (electron/move-to-applications.cjs),
// so it is installed as a person installs it.
const app = "/Applications/Arden.app";
const dataRoot = path.join(homedir(), ".arden");
const serverLog = path.join(dataRoot, "logs", "server.jsonl");
const logsDir = path.join(process.env.RUNNER_TEMP ?? tmpdir(), "launch-smoke", "logs");
const { version } = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) =>
  console.log(`[launch-smoke ${new Date().toISOString().slice(11, 19)}] ${message}`);
// System tools, as update-smoke.mjs runs them.
const attempt = (command, args) => spawnSync(command, args, { stdio: "ignore" });
const appRunning = () => attempt("pgrep", ["-x", PROCESS_NAME]).status === 0;

async function waitFor(what, timeoutMs, probe) {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
    await sleep(2_000);
  }
}

async function main() {
  if (process.platform !== "darwin") throw new Error("The launch smoke runs on macOS only");
  if (!existsSync(built))
    throw new Error(`No app at ${built}: run \`just package-mac-arm64\` first`);
  if (existsSync(app) || existsSync(dataRoot) || appRunning())
    throw new Error(
      `${app} or ${dataRoot} exists, or Arden is running: this smoke needs a clean Mac`
    );
  execFileSync("ditto", [built, app], { stdio: "inherit" });

  mkdirSync(logsDir, { recursive: true });
  const since = new Date().toISOString();
  execFileSync(
    "open",
    [
      "-a",
      app,
      "--stdout",
      path.join(logsDir, "main.out.log"),
      "--stderr",
      path.join(logsDir, "main.err.log")
    ],
    { stdio: "inherit" }
  );
  log(`launched ${version}; waiting for its server`);

  await waitFor(`the ${version} server to report ready in ${serverLog}`, 5 * 60_000, () => {
    if (Date.now() - Date.parse(since) > 20_000 && !appRunning())
      throw new Error("Arden exited while its server was starting");
    const logText = existsSync(serverLog) ? readFileSync(serverLog, "utf8") : "";
    return daemonReady({ logText, version, since });
  });
  log("the server reported ready");

  await sleep(20_000);
  if (!appRunning()) throw new Error("Arden exited within 20 s of its server reporting ready");
  log("still running 20 s later");

  attempt("osascript", ["-e", `quit app "${PROCESS_NAME}"`]);
  await waitFor("Arden to quit", 60_000, () => !appRunning());
  log("quit cleanly");
}

// A failure leaves the app as it is: the runner is thrown away, and this never closes an app.
main().catch((error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
