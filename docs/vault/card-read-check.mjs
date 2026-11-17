// Vault step 4, fifth and seventh security reviews: a tab Arden types a card into belongs to the
// owner, from before the first character (the agent's connection is gone then). Run
// through Arden's real tool host, the shipped agent-browser and headless Chrome, on local pages
// with test values only.
//
//   node docs/vault/card-read-check.mjs            (from the app repo root)
//
// The reviewer's probe read the card back through the tab list (a form without a method submits
// with GET, so the address holds the number and the code), through a tab's address on an allowed
// read, through a wait for the address, and through a shop's own "+" stepper. Now every operation
// on the tab but closing it is refused before the browser is asked, and no address or title of the
// tab leaves the main process. This script checks out on two such shops with the real checkout and
// then tries each of those channels, and every other operation, against the real host.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../apps/desktop");
const { createBrowserToolHost } = require(`${APP}/electron/browser-tool-host.cjs`);
const { agentManager } = require(`${APP}/electron/browser-card-gate.cjs`);
// The engine the dev app runs: the cached binary its manifest names.
const AB = path.join(APP, ".cache/agent-browser", require(`${APP}/electron/agent-browser-manifest.cjs`).assetFor().name);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const NUMBER = "4242424242424242";
const CODE = "105";
const CARD_ID = "c".repeat(24);
const HANDED = "the tab belongs to the user now";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "arden-card-read-"));
const policy = path.join(work, "policy.json");
fs.writeFileSync(
  policy,
  JSON.stringify({ default: "allow", allow: [], deny: ["batch", "cookies", "eval", "network", "storage"], confirm: [] })
);

const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

// ---- the shops ---------------------------------------------------------------------------------
const CHECKOUT = (extra) =>
  `<!doctype html><html><body><h1>Checkout</h1><div id=wrap><form id=f ${extra}><input name="cardnumber" aria-label="Card number" autocomplete="cc-number"><input name="cvc" aria-label="Security code" autocomplete="cc-csc"><button id=pay type=submit>Pay</button></form></div></body></html>`;
const server = http.createServer((req, res) => {
  const key = req.url.slice(1).split("?")[0];
  res.writeHead(200, { "content-type": "text/html" });
  if (key === "stepper")
    return res.end(
      CHECKOUT(
        `onsubmit="event.preventDefault(); document.getElementById('wrap').innerHTML = '<p>Thanks for your order</p><label>Quantity <input id=q type=number value=1></label><button onclick=&quot;q.value = Number(q.value) + 1&quot;>Add one</button>'"`
      )
    );
  // A form without a method: Pay submits with GET, so the address holds the card.
  if (key === "getform") return res.end(CHECKOUT(""));
  res.end(`<!doctype html><title>Order 7 for Alex</title><p>Order received</p>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const SHOP = `http://localhost:${server.address().port}`;

// ---- headless Chrome, and a debugger the way Electron hands one to Arden -------------------------
const port = 9400 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(work, "chrome-"));
const chrome = spawn(
  CHROME,
  ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--site-per-process", "--no-first-run", "about:blank"],
  { stdio: "ignore" }
);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let version;
for (let tries = 0; tries < 50 && !version; tries++) {
  version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json(), () => undefined);
  if (!version) await sleep(200);
}
const socket = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener("open", resolve));
let nextId = 0;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result);
});
const raw = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
const targets = await raw("Target.getTargets");
const pageTarget = targets.targetInfos.find((info) => info.type === "page");
const { sessionId: pageSession } = await raw("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true });
await raw("Page.enable", {}, pageSession);
const debuggerApi = {
  isAttached: () => true,
  // Electron's webContents.debugger: no session means the page itself.
  sendCommand: (method, params = {}, sessionId) =>
    method.startsWith("Target.") ? raw(method, params) : raw(method, params, sessionId ?? pageSession)
};
let current = "about:blank";
const guest = Object.assign(new EventEmitter(), {
  isDestroyed: () => false,
  getURL: () => current,
  debugger: debuggerApi,
  navigationHistory: { getActiveIndex: () => 0, removeEntryAtIndex: () => false },
  executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) =>
    (await raw("Runtime.evaluate", { expression: code, returnByValue: true }, pageSession)).result.value
});
const tab = { id: "browser-tab-1", profileId: "default", ownership: "agent", revision: 1, cardShop: null, sleeping: null, viewScale: 1, guest };
const realUrl = async () => (await raw("Runtime.evaluate", { expression: "location.href", returnByValue: true }, pageSession)).result.value;
const navigate = async (url) => {
  current = url;
  await raw("Page.navigate", { url }, pageSession);
  await sleep(700);
  guest.emit("did-navigate", {}, url);
};

// ---- Arden's tool host, with the shipped agent-browser ------------------------------------------
const grant = { cardId: CARD_ID, origin: SHOP, expiresAt: Number.POSITIVE_INFINITY, place: undefined, allowedFrames: new Set([SHOP]), title: "Visa ending 4242", amount: "$1.00" };
const host = createBrowserToolHost({
  // The manager the agent's host gets in the app: tabs pass through agentManager.
  manager: agentManager({
    requireTab: (ref) => {
      if (ref !== tab.id) throw new Error("no tab");
      return tab;
    },
    hasSessionTab: () => true,
    listTabs: () => [{ tab_ref: tab.id, title: "Checkout for Alex", url: current, favicon_url: null, permission_request: null }],
    selectTab: () => {},
    closeTab: () => {},
    noteAgentUse: () => {},
    wake: () => undefined,
    applyScope: () => {}
  }),
  adapter: {
    release: () => {},
    // The handover ends this script's agent-browser session for the tab, as Arden's adapter does.
    endSession: async () => {
      try {
        execFileSync(AB, ["--session", "cardread", "close"], { stdio: "ignore", env: { ...process.env, AGENT_BROWSER_ACTION_POLICY: policy } });
      } catch {}
    },
    execute: async (_tab, command, args, options = {}) => {
      try {
        return JSON.parse(
          execFileSync(AB, ["--json", "--session", "cardread", "--content-boundaries", "--max-output", String(options.maxOutputChars ?? 20000), "--action-policy", policy, "--cdp", String(port), command, ...args], {
            env: { ...process.env, AGENT_BROWSER_ACTION_POLICY: policy }
          }).toString()
        );
      } catch (error) {
        try {
          return JSON.parse(error.stdout.toString());
        } catch {
          throw error;
        }
      }
    }
  },
  cardPayments: () => ({
    grantFor: (_guest, origin, id) => (origin === SHOP && id === CARD_ID ? grant : undefined),
    resolveCard: async () => ({
      entry: { brand: "Visa", last4: "4242" },
      card: { number: NUMBER, expiry: { month: 8, year: 2040 }, securityCode: CODE, nameOnCard: "Alex Morgan" }
    })
  })
});
const run = (operation) =>
  host.execute({ sessionId: "s1", operation }).then(
    (output) => ({ ok: true, text: JSON.stringify(output) }),
    (error) => ({ ok: false, text: String(error.message) })
  );
const snapshot = () => run({ type: "snapshot", tabRef: tab.id, mode: "interactive", maxChars: 20000 });
// The output comes back as JSON text: lines are "\\n" and quotes are \\" in it.
const refOf = (text, label) =>
  /ref=(e\d+)/.exec(
    text
      .split("\\n")
      .map((line) => line.replaceAll("\\", ""))
      .find((line) => line.includes(label)) ?? ""
  )?.[1];
const leaks = (text) => text.includes(NUMBER) || /cvc=|cardnumber=|Order 7|Checkout for Alex/.test(text) || text.includes(`=${CODE}`);
const checkout = async (key) => {
  tab.cardShop = null;
  await navigate(`${SHOP}/${key}`);
  const before = await snapshot();
  return run({
    type: "card_checkout",
    tabRef: tab.id,
    profileRef: "default",
    origin: SHOP,
    expectedRevision: tab.revision,
    card: CARD_ID,
    fields: [
      { nodeRef: `@${refOf(before.text, '"Card number"')}`, field: "number" },
      { nodeRef: `@${refOf(before.text, '"Security code"')}`, field: "security_code" }
    ],
    payRef: `@${refOf(before.text, '"Pay"')}`
  });
};

try {
  // 1. A form without a method: Pay puts the card into the tab's address.
  const paid = await checkout("getform");
  await sleep(700);
  current = await realUrl();
  check("the GET form put the card into the real address (the channel exists)", current.includes(`cvc=${CODE}`), current);
  check("vault_checkout hands the tab over and says so", paid.ok && /Arden cannot read or use that tab any more/.test(paid.text) && !leaks(paid.text), paid.text.slice(0, 160));
  const tabs = await run({ type: "tabs" });
  check("the tab list shows a payment tab and its shop's site, no address or title", tabs.ok && tabs.text.includes(`Payment tab at localhost:`) && !leaks(tabs.text), tabs.text.slice(0, 200));
  const asked = [];
  const attempts = {
    snapshot: { type: "snapshot", tabRef: tab.id, mode: "interactive", maxChars: 20000 },
    text: { type: "snapshot", tabRef: tab.id, mode: "text", maxChars: 20000 },
    waitUrl: { type: "wait", tabRef: tab.id, condition: "url", value: `**cvc=1*`, timeoutMs: 500 },
    waitLoad: { type: "wait", tabRef: tab.id, condition: "load", value: "load", timeoutMs: 500 },
    waitTime: { type: "wait", tabRef: tab.id, condition: "time", value: "100", timeoutMs: 500 },
    click: { type: "act", tabRef: tab.id, profileRef: "default", origin: SHOP, expectedRevision: tab.revision, action: "click", target: { nodeRef: "@e1", exact: false } },
    press: { type: "act", tabRef: tab.id, profileRef: "default", origin: SHOP, expectedRevision: tab.revision, action: "press", value: "Enter" },
    screenshot: { type: "screenshot", tabRef: tab.id, annotated: false },
    open: { type: "open", url: `${SHOP}/getform`, disposition: "current", tabRef: tab.id, profileRef: "default" }
  };
  for (const [name, operation] of Object.entries(attempts)) {
    const answer = await run(operation);
    asked.push(answer);
    check(`${name} on the handed-over tab is refused`, !answer.ok && answer.text.includes(HANDED) && !leaks(answer.text), answer.text.slice(0, 120));
  }
  const closed = await run({ type: "close", tabRef: tab.id });
  check("closing it works, and carries no address", closed.ok && !leaks(closed.text) && !closed.text.includes(SHOP), closed.text.slice(0, 160));
  // 2. A shop whose own "+" stepper would let clicks put digits into a control.
  const stepped = await checkout("stepper");
  check("the stepper shop's checkout hands the tab over", stepped.ok && tab.cardShop === SHOP);
  const plus = await run({ type: "act", tabRef: tab.id, profileRef: "default", origin: SHOP, expectedRevision: tab.revision, action: "click", target: { nodeRef: "@e3", exact: false } });
  const read = await snapshot();
  check("its stepper cannot be clicked and its page cannot be read", !plus.ok && plus.text.includes(HANDED) && !read.ok && read.text.includes(HANDED), `${plus.text.slice(0, 60)} | ${read.text.slice(0, 60)}`);
} finally {
  socket.close();
  try {
    execFileSync(AB, ["--session", "cardread", "close"], { stdio: "ignore" });
  } catch {}
  chrome.kill("SIGTERM");
  server.close();
  await sleep(500);
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`${results.filter((result) => result.pass).length}/${results.length} passed`);
process.exit(results.every((result) => result.pass) ? 0 : 1);
