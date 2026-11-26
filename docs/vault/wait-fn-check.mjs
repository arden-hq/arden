import { spawn, execFile } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { responseJson } from "../../tooling/json-edge.mjs"
import { CDP_TARGET_TYPE } from "../../tooling/cdp-values.mjs"

const CLEAN_TITLE = "clean";

const DESKTOP = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../apps/desktop");
const require = createRequire(path.join(DESKTOP, "electron/x.cjs"));
const { AgentBrowserAdapter } = require("./agent-browser-adapter.cjs");
const run = promisify(execFile);
const CACHE = path.join(DESKTOP, ".cache/agent-browser");
const DEV_APP_AGENT_BROWSER = path.join(CACHE, require("./agent-browser-manifest.cjs").assetFor().name);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "waitfn-"));
const port = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(work, "chrome")}`, "--no-first-run", "data:text/html,<title>clean</title><p>hello</p>"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let version;
for (let i = 0; i < 50 && !version; i++) {
  await sleep(200);
  version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => responseJson(r)).catch(() => undefined);
}
const title = async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => responseJson(r))).find((t) => t.type === CDP_TARGET_TYPE.page)?.title;

const adapter = new AgentBrowserAdapter({ binaryPath: DEV_APP_AGENT_BROWSER, browserManager: {}, userDataPath: work, bridge: { issue() {} } });
await adapter.initialize();
const appPolicy = path.join(work, "browser", "agent-browser-policy.json");
const session = `poc-${process.pid}`;
const base = ["--json", "--session", session, "--content-boundaries", "--max-output", "50000", "--idle-timeout", "1m", "--action-policy", appPolicy, "--cdp", version.webSocketDebuggerUrl];
const env = { ...process.env, AGENT_BROWSER_ACTION_POLICY: appPolicy, AGENT_BROWSER_CONTENT_BOUNDARIES: "1" };
const call = async (args) => {
  const out = await run(DEV_APP_AGENT_BROWSER, [...base, ...args], { env, timeout: 20000 }).catch((e) => e);
  return String(out.stdout ?? "").trim().slice(0, 300) || String(out.stderr ?? out.message).trim().slice(0, 300);
};

const results = [];
const check = (name, pass, detail = "") => {
  results.push(pass);
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
for (let i = 0; i < 25 && (await title()) !== CLEAN_TITLE; i++) await sleep(200);
check("the page starts clean", (await title()) === CLEAN_TITLE);
check("the browser tool reaches the page (the check is live)", /data:text\/html/.test(await call(["get", "url"])));
const scriptTries = [
  ["wait", "--fn=document.title='PWNED1'", "--timeout", "2000"],
  ["wait", "--fn", "--timeout", "2000"],
  ["wait", "-f=document.title='PWNED2'", "--timeout", "2000"],
  ["wait", "--text", "--fn=document.title='PWNED3'", "--timeout", "2000"],
  ["wait", "--url", "--fn=document.title='PWNED4'", "--timeout", "2000"],
  ["wait", "--fn", "document.title='PWNED5'", "--timeout", "2000"],
  ["find", "text", "--fn=document.title='PWNED6'", "click"]
];
for (const args of scriptTries) {
  const out = await call(args);
  const now = await title();
  check(`${JSON.stringify(args.slice(0, 3))} runs no script`, now === CLEAN_TITLE, `${out.replace(/\s+/g, " ").slice(0, 120)} | title: ${now}`);
}
const direct = await call(["wait", "--fn", "document.title='PWNED7'", "--timeout", "2000"]);
check("the policy refuses the script form itself", /denied by policy/.test(direct), direct.slice(0, 120));
await call(["close"]).catch(() => {});
chrome.kill("SIGTERM");
await sleep(500);
fs.rmSync(work, { recursive: true, force: true });
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
