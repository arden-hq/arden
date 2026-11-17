// Vault step 4, fourth security review: page reads of a card tab, through Arden's real tool host,
// the shipped agent-browser and headless Chrome, on local pages with test values only.
//
//   node docs/vault/card-read-check.mjs            (from the app repo root)
//
// The reviewer's probe found that Chrome puts a field's value into the accessible name of the
// elements around it (a table cell, a link, a heading, an option, a role override,
// aria-labelledby), so no filter of the snapshot text can hide it. The rule now is structural:
// in a tab a card was typed into, a page read is given only when no form control anywhere in the
// tab (every frame, every open shadow root) still holds the typed number or security code.
//
// This script types the card through the real checkout on a first page, then, for every page
// shape of the probe and the frame, shadow, textarea, contenteditable and SPA cases, puts the code
// into the control as the fill would, asks for a snapshot in both modes (each must be refused),
// takes the form away, and asks again (each must be read, without the code).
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
const AB = fs
  .readdirSync(path.join(APP, ".cache/agent-browser"))
  .map((name) => path.join(APP, ".cache/agent-browser", name))
  .find((file) => /agent-browser-darwin/.test(file));
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const NUMBER = "4242424242424242";
const CODE = "737";
const CARD_ID = "c".repeat(24);
const HELD = "The card is still in the form";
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

// ---- the pages ---------------------------------------------------------------------------------
const VARIANTS = {
  plain: `<input autocomplete="cc-csc">`,
  roleCell: `<table><tr><td><input autocomplete="cc-csc" role="gridcell"></td></tr></table>`,
  roleOption: `<input autocomplete="cc-csc" role="option">`,
  roleButton: `<input autocomplete="cc-csc" role="button">`,
  roleSlider: `<input autocomplete="cc-csc" role="slider">`,
  roleRadio: `<input autocomplete="cc-csc" role="radio">`,
  roleLink: `<input autocomplete="cc-csc" role="link">`,
  roleHeading: `<input autocomplete="cc-csc" role="heading">`,
  roleTreeitem: `<input autocomplete="cc-csc" role="treeitem">`,
  roleLabelled: `<span id=l>CVC</span><input autocomplete="cc-csc" aria-labelledby="l x"><span id=x></span>`,
  labelledBySelf: `<input id=c autocomplete="cc-csc" aria-labelledby="c">`,
  layoutTable: `<table><tr><td>CVC</td><td><input autocomplete="cc-csc"></td></tr></table>`,
  dataTable: `<table><tr><th>Field</th><th>Value</th></tr><tr><td>CVC</td><td><input autocomplete="cc-csc"></td></tr></table>`,
  inLink: `<a href="#x">CVC <input autocomplete="cc-csc"></a>`,
  inSummary: `<details open><summary>CVC <input autocomplete="cc-csc"></summary></details>`,
  inHeading: `<h3>CVC <input autocomplete="cc-csc"></h3>`,
  inListOption: `<ul role="listbox"><li role="option">CVC <input autocomplete="cc-csc"></li></ul>`,
  inTreeitem: `<ul role="tree"><li role="treeitem">CVC <input autocomplete="cc-csc"></li></ul>`,
  inRadio: `<div role="radiogroup"><div role="radio" aria-checked="true">Card <input autocomplete="cc-csc"></div></div>`,
  inDialog: `<div role="dialog" aria-labelledby="t"><p id="t">Enter CVC <input autocomplete="cc-csc"></p></div>`,
  ariaRow: `<div role="grid"><div role="row"><div role="gridcell">CVC <input autocomplete="cc-csc"></div></div></div>`,
  labelledByContainer: `<div id="t">CVC <input autocomplete="cc-csc"></div><button aria-labelledby="t">x</button>`,
  inShadow: `<div id=h></div><script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<input autocomplete="cc-csc">';</script>`,
  textarea: `<textarea name="cvc"></textarea>`,
  contenteditable: `<div contenteditable="true" aria-label="CVC"></div>`,
  sameOriginFrame: `<iframe srcdoc='<input autocomplete="cc-csc">'></iframe>`,
  crossOriginFrame: "CROSS",
  paddedCode: `<input autocomplete="cc-csc" data-pad="1">`
};
const page = (body) => `<!doctype html><html><body><h1>Pay</h1><form id=f>${body}</form><button id=pay>Pay</button></body></html>`;
const frameServer = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<!doctype html><input autocomplete="cc-csc" style="width:200px">`);
});
await new Promise((resolve) => frameServer.listen(0, "127.0.0.1", resolve));
const framePort = frameServer.address().port;
const server = http.createServer((req, res) => {
  const key = req.url.slice(1).split("?")[0];
  if (key !== "register" && key !== "stay" && !VARIANTS[key]) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { "content-type": "text/html" });
  if (key === "register")
    return res.end(
      `<!doctype html><html><body><h1>Checkout</h1><form id=f><input aria-label="Card number" autocomplete="cc-number"><input aria-label="Security code" autocomplete="cc-csc"></form>` +
        `<button id=pay onclick="document.getElementById('f').remove(); document.body.insertAdjacentHTML('beforeend','<p>Thanks for your order</p>')">Pay</button></body></html>`
    );
  if (key === "stay")
    return res.end(
      `<!doctype html><html><body><h1>Checkout</h1><form><input aria-label="Card number" autocomplete="cc-number"><input aria-label="Security code" autocomplete="cc-csc"></form><button>Pay</button></body></html>`
    );
  if (key === "crossOriginFrame")
    return res.end(page(`<iframe src="http://127.0.0.1:${framePort}/" style="width:300px;height:60px"></iframe>`));
  res.end(page(VARIANTS[key]));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
// The shop is on "localhost", the cross-origin frame on "127.0.0.1": another site.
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
const tab = { id: "browser-tab-1", profileId: "default", ownership: "agent", revision: 1, cardTyped: false, sleeping: null, guest };
const navigate = async (url) => {
  current = url;
  await raw("Page.navigate", { url }, pageSession);
  await sleep(700);
  guest.emit("did-navigate", {}, url);
};

// ---- Arden's tool host, with the shipped agent-browser ------------------------------------------
const grant = { cardId: CARD_ID, origin: SHOP, expiresAt: Number.POSITIVE_INFINITY, place: undefined, allowedFrames: new Set([SHOP]), title: "Visa ending 4242", amount: "$1.00" };
const host = createBrowserToolHost({
  manager: {
    requireTab: (ref) => {
      if (ref !== tab.id) throw new Error("no tab");
      return tab;
    },
    hasSessionTab: () => true,
    listTabs: () => [],
    noteAgentUse: () => {},
    wake: () => undefined,
    applyScope: () => {}
  },
  adapter: {
    release: () => {},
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
const snapshot = (mode) => run({ type: "snapshot", tabRef: tab.id, mode, maxChars: 20000 });
// The output comes back as JSON text: lines are "\\n" and quotes are \\" in it.
const refOf = (text, label) =>
  /ref=(e\d+)/.exec(
    text
      .split("\\n")
      .map((line) => line.replaceAll("\\", ""))
      .find((line) => line.includes(label)) ?? ""
  )?.[1];

try {
  // 1. The real checkout: the snapshot before the card, then the card and the Pay click in one call.
  await navigate(`${SHOP}/register`);
  const before = await snapshot("interactive");
  const numberRef = refOf(before.text, '"Card number"');
  const codeRef = refOf(before.text, '"Security code"');
  const payRef = refOf(before.text, '"Pay"');
  const paid = await run({
    type: "card_checkout",
    tabRef: tab.id,
    profileRef: "default",
    origin: SHOP,
    expectedRevision: tab.revision,
    card: CARD_ID,
    fields: [
      { nodeRef: `@${numberRef}`, field: "number" },
      { nodeRef: `@${codeRef}`, field: "security_code" }
    ],
    payRef: `@${payRef}`
  });
  check("the checkout typed the card and clicked Pay in one call", paid.ok && /clicked @e/.test(paid.text), paid.text.slice(0, 200));
  const after = await snapshot("text");
  check(
    "after Pay unmounted the form (an SPA, no navigation), the page is read, without the card",
    after.ok && !after.text.includes("Card number") && !after.text.includes(CODE) && !after.text.includes(NUMBER),
    after.text.slice(0, 160)
  );
  // 2. A shop that keeps the form after Pay: every read is refused.
  await navigate(`${SHOP}/stay`);
  const stayRefs = await snapshot("interactive");
  await run({
    type: "card_checkout",
    tabRef: tab.id,
    profileRef: "default",
    origin: SHOP,
    expectedRevision: tab.revision,
    card: CARD_ID,
    fields: [{ nodeRef: `@${refOf(stayRefs.text, '"Security code"')}`, field: "security_code" }],
    payRef: `@${refOf(stayRefs.text, '"Pay"')}`
  });
  for (const mode of ["interactive", "text"]) {
    const read = await snapshot(mode);
    check(`a form that still holds the card refuses the ${mode} read`, !read.ok && read.text.includes(HELD), read.text.slice(0, 120));
  }
  // 3. Every page shape of the reviewer's probe, the frames, shadow DOM, textarea, contenteditable.
  for (const key of Object.keys(VARIANTS)) {
    await navigate(`${SHOP}/${key}`);
    const typed = key === "paddedCode" ? `0${CODE} ` : CODE;
    if (key === "crossOriginFrame") {
      const frames = (await raw("Target.getTargets")).targetInfos.filter((info) => info.type === "iframe");
      const frame = frames.find((info) => info.url.includes(`127.0.0.1:${framePort}`));
      const { sessionId } = await raw("Target.attachToTarget", { targetId: frame.targetId, flatten: true });
      await raw("Runtime.evaluate", { expression: "document.querySelector('input').focus()" }, sessionId);
      await raw("Input.insertText", { text: typed }, sessionId);
    } else {
      await raw(
        "Runtime.evaluate",
        {
          expression: `(() => { const f = document.querySelector('iframe'); const d = f ? f.contentDocument : document; const h = document.getElementById('h'); const e = h && h.shadowRoot ? h.shadowRoot.querySelector('input') : d.querySelector('input, textarea, [contenteditable]'); e.focus(); return true; })()`
        },
        pageSession
      );
      await raw("Input.insertText", { text: typed }, pageSession);
    }
    await sleep(150);
    const held = [await snapshot("interactive"), await snapshot("text")];
    check(`${key}: refused while the control holds the code`, held.every((read) => !read.ok && read.text.includes(HELD)), held.map((read) => read.text.slice(0, 60)).join(" | "));
    await raw("Runtime.evaluate", { expression: "document.getElementById('f').remove(); document.body.insertAdjacentHTML('beforeend', '<p>Done</p>'); 1" }, pageSession);
    await sleep(150);
    const gone = [await snapshot("interactive"), await snapshot("text")];
    check(`${key}: read once the form is gone, without the code`, gone.every((read) => read.ok && !read.text.includes(CODE)), gone.map((read) => read.text.slice(0, 60)).join(" | "));
  }
} finally {
  socket.close();
  try {
    execFileSync(AB, ["--session", "cardread", "close"], { stdio: "ignore" });
  } catch {}
  chrome.kill("SIGTERM");
  server.close();
  frameServer.close();
  await sleep(500);
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`${results.filter((result) => result.pass).length}/${results.length} passed`);
process.exit(results.every((result) => result.pass) ? 0 : 1);
