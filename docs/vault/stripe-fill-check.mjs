// Vault step 4: Arden's real tool host and guarded checkout on Stripe's real card frames
// (js.stripe.com, Stripe test mode, the public sample test key, the test card 4242 4242 4242 4242),
// in headless Chrome with a throwaway profile. Only the agent's own clicks by ref are stood in for:
// the shipped agent-browser shows nothing inside Stripe's frames (they carry role="presentation",
// and its snapshot expands only nodes whose role is Iframe), so the agent has no refs for them.
// Everything Arden does is real: the 6a checks, the handover, its own clicks and typing, Pay.
//
//   node docs/vault/stripe-fill-check.mjs [output folder]      (from the app repo root)
import { spawn } from "node:child_process";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../apps/desktop");
const OUT = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "arden-stripe-fill-")));
fs.mkdirSync(OUT, { recursive: true });
const { createBrowserToolHost } = require(`${APP}/electron/browser-tool-host.cjs`);
const { agentManager } = require(`${APP}/electron/browser-card-gate.cjs`);
const { serveShops } = await import("./stripe-shop.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "sh-"));
const port = 9600 + Math.floor(Math.random() * 300);
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${work}/c`, "--no-first-run", "--site-per-process", "--window-size=1000,1000", "about:blank"], { stdio: "ignore" });
await sleep(2500);
const ports = await serveShops();
const v = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
const ws = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener("open", r));
let n = 0; const pend = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const w = pend.get(m.id); pend.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } });
const raw = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++n; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
const page = (await raw("Target.getTargets")).targetInfos.find((t) => t.type === "page");
const { sessionId: ps } = await raw("Target.attachToTarget", { targetId: page.targetId, flatten: true });
await raw("Page.enable", {}, ps);
const debuggerApi = { isAttached: () => true, attach() {}, sendCommand: (m, p = {}, s) => (m.startsWith("Target.") ? raw(m, p) : raw(m, p, s ?? ps)) };
let current = "about:blank";
const guest = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => current, debugger: debuggerApi,
  executeJavaScriptInIsolatedWorld: async (_w, [{ code }]) => (await raw("Runtime.evaluate", { expression: code, returnByValue: true }, ps)).result.value });
const tab = { id: "browser-tab-1", profileId: "default", ownership: "agent", revision: 1, cardShop: null, openerTabId: null, sleeping: null, viewScale: 1, guest };
// The agent's ref clicks: focus the element the ref names, in its own frame.
let refs = {};
const focusRef = async (ref) => {
  const { label, top } = refs[ref];
  const find = `(() => { const el = [...document.querySelectorAll("input,button")].find(e => e.getAttribute("aria-label") === ${JSON.stringify(label)} || e.textContent === ${JSON.stringify(label)}); if (!el) return false; el.focus(); return true; })()`;
  if (top) return (await raw("Runtime.evaluate", { expression: find, returnByValue: true }, ps)).result.value;
  for (const t of (await raw("Target.getTargets")).targetInfos.filter((t) => t.type === "iframe" && t.url.includes("js.stripe.com"))) {
    const { sessionId } = await raw("Target.attachToTarget", { targetId: t.targetId, flatten: true });
    const ok = (await raw("Runtime.evaluate", { expression: find, returnByValue: true }, sessionId)).result.value;
    await raw("Target.detachFromTarget", { sessionId }).catch(() => {});
    if (ok) return true;
  }
  return false;
};
const CARD_ID = "c".repeat(24);
const host = createBrowserToolHost({
  manager: agentManager({ requireTab: (r) => { if (r !== tab.id) throw new Error("no tab"); return tab; }, hasSessionTab: () => true,
    listTabs: () => [{ tab_ref: tab.id, title: "Checkout", url: current }], selectTab() {}, closeTab() {}, noteAgentUse() {}, wake: () => undefined, applyScope() {} }),
  adapter: { release() {}, endSession: async () => {}, execute: async (_t, command, [ref]) => ({ success: await focusRef(ref), error: "no element" }) },
  cardPayments: () => ({
    grantFor: (_g, origin, id) => (id === CARD_ID && origin === new URL(current).origin ? grant : undefined),
    resolveCard: async () => ({ entry: { brand: "Visa", last4: "4242" }, card: { number: "4242424242424242", expiry: { month: 8, year: 2040 }, securityCode: "737", nameOnCard: "Test Card" } })
  })
});
let grant;
const LABELS = {
  card: ["Credit or debit card number", "Credit or debit card expiration date", "Credit or debit card CVC/CVV"],
  split: ["Credit or debit card number", "Credit or debit card expiration date", "Credit or debit card CVC/CVV"],
  payment: ["Card number", "Expiration date", "Security code"]
};
const results = [];
const check = (name, pass, detail = "") => {
  results.push(pass);
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
for (const shape of ["card", "split", "payment"]) {
  current = `http://localhost:${ports[shape]}/`;
  await raw("Page.navigate", { url: current }, ps); await sleep(7000);
  grant = { cardId: CARD_ID, origin: new URL(current).origin, expiresAt: Infinity, place: undefined, allowedFrames: new Set(), title: "Visa ending 4242", amount: "$1.00" };
  refs = { "@e1": { label: LABELS[shape][0] }, "@e2": { label: LABELS[shape][1] }, "@e3": { label: LABELS[shape][2] }, "@e9": { label: "Pay", top: true } };
  tab.cardShop = null;
  const out = await host.execute({ sessionId: "s1", operation: { type: "card_checkout", tabRef: tab.id, profileRef: "default", origin: grant.origin, expectedRevision: tab.revision, card: CARD_ID,
    fields: [{ nodeRef: "@e1", field: "number" }, { nodeRef: "@e2", field: "expiry" }, { nodeRef: "@e3", field: "security_code" }], payRef: "@e9" } }).then((o) => o.result, (e) => `ERROR ${e.message}`);
  let text = "";
  for (let i = 0; i < 30 && !text; i++) { text = (await raw("Runtime.evaluate", { expression: "document.getElementById('result').textContent", returnByValue: true }, ps)).result.value; if (!text) await sleep(500); }
  const shot = await raw("Page.captureScreenshot", { format: "png" }, ps);
  fs.writeFileSync(path.join(OUT, `stripe-${shape}.png`), Buffer.from(shot.data, "base64"));
  check(`${shape}: Arden typed the card into Stripe's frames and clicked Pay`, /Arden typed the card and clicked Pay/.test(out), out.slice(0, 120));
  check(`${shape}: Stripe accepted the card from its own frame`, /^accepted: visa ending 4242/i.test(text), text);
  const read = await host.execute({ sessionId: "s1", operation: { type: "snapshot", tabRef: tab.id, mode: "interactive", maxChars: 20000 } }).then((o) => JSON.stringify(o), (e) => e.message);
  check(`${shape}: the tab is handed over; a read is refused`, tab.cardShop !== null && /the tab belongs to the user now/.test(read), read.slice(0, 100));
  check(`${shape}: no result holds the number or the code`, !/4242[ -]?4242[ -]?4242[ -]?4242|737/.test(out + read));
}
console.log(`${results.filter(Boolean).length}/${results.length} passed; screenshots in ${OUT}`);
chrome.kill();
await sleep(1000);
fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
process.exit(results.every(Boolean) ? 0 : 1);
