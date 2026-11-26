import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { daemonReady } from "./update-smoke-plan.mjs";
import { readJsonFileSync } from "../../../../tooling/json-edge.mjs";
import { PLATFORM } from "../../../../tooling/node-values.mjs";

const { errorText } = createRequire(import.meta.url)("../../electron/unknown.cjs");

const PROCESS_NAME = "Arden";
const desktop = path.resolve(import.meta.dirname, "../..");
const built = path.join(desktop, "release/mac-arm64/Arden.app");
const app = "/Applications/Arden.app";
const dataRoot = path.join(homedir(), ".arden");
const serverLog = path.join(dataRoot, "logs", "server.jsonl");
const logsDir = path.join(process.env.RUNNER_TEMP ?? tmpdir(), "launch-smoke", "logs");
const { version } = readJsonFileSync(path.join(desktop, "package.json"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) =>
  console.log(`[launch-smoke ${new Date().toISOString().slice(11, 19)}] ${message}`);
const attempt = (command, args) => spawnSync(command, args, { stdio: "ignore" });
const run = (command, args) => execFileSync(command, args, { stdio: "inherit" });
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
  if (process.platform !== PLATFORM.darwin) throw new Error("The launch smoke runs on macOS only");
  if (!existsSync(built)) throw new Error(`No app at ${built}: run \`just package\` first`);
  if (existsSync(app) || existsSync(dataRoot) || appRunning())
    throw new Error(
      `${app} or ${dataRoot} exists, or Arden is running: this smoke needs a clean Mac`
    );
  run("ditto", [built, app]);

  mkdirSync(logsDir, { recursive: true });
  const since = new Date().toISOString();
  run("open", [
    "-a",
    app,
    "--stdout",
    path.join(logsDir, "main.out.log"),
    "--stderr",
    path.join(logsDir, "main.err.log")
  ]);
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

main().catch((error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
