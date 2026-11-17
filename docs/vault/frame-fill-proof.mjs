// Proof: can a host type into a card field that lives in a cross-site frame,
// using the same browser debugging commands Arden's guarded fill uses?
// Shop page: http://localhost:P1   Payment frame: http://127.0.0.1:P2 (another site).
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const listen = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(server));
  });

const frameServer = await listen((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end(`<body style="margin:0"><input id="cc" autocomplete="cc-number" style="width:300px;height:30px">
<input id="other" style="width:300px;height:30px"></body>`);
});
const framePort = frameServer.address().port;
const shopServer = await listen((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end(`<body style="margin:0"><h1 style="margin:0;height:100px">Shop</h1>
<iframe id="pay" src="http://127.0.0.1:${framePort}/" style="border:0;width:400px;height:100px"></iframe></body>`);
});
const shopPort = shopServer.address().port;

const profile = mkdtempSync(join(tmpdir(), "frame-proof-"));
const chrome = spawn(
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--site-per-process", "--no-first-run", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"] }
);
const wsUrl = await new Promise((resolve, reject) => {
  let buffer = "";
  chrome.stderr.on("data", (chunk) => {
    buffer += chunk;
    const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
    if (match) resolve(match[1]);
  });
  setTimeout(() => reject(new Error("Chrome did not start")), 15000);
});

const socket = new WebSocket(wsUrl);
await new Promise((resolve) => (socket.onopen = resolve));
let nextId = 1;
const pending = new Map();
const events = [];
socket.onmessage = (message) => {
  const data = JSON.parse(message.data);
  if (data.id && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id);
    pending.delete(data.id);
    data.error ? reject(new Error(data.error.message)) : resolve(data.result);
  } else events.push(data);
};
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = async (sessionId, expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId: page } = await send("Target.attachToTarget", { targetId, flatten: true });
await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, page);
await send("Page.enable", {}, page);
await send("Page.navigate", { url: `http://localhost:${shopPort}/` }, page);
await sleep(1500);

const frameEvent = events.find((e) => e.method === "Target.attachedToTarget" && e.params.targetInfo.type === "iframe");
const frame = frameEvent?.params.sessionId;
const out = {};
out.frameIsSeparateTarget = Boolean(frame);
out.frameUrl = frameEvent?.params.targetInfo.url;

// Click the card field inside the frame (frame starts at y=100; field is at its top-left).
for (const type of ["mousePressed", "mouseReleased"])
  await send("Input.dispatchMouseEvent", { type, x: 40, y: 115, button: "left", clickCount: 1 }, page);
await sleep(300);

out.topPageSeesFocusOn = await evaluate(page, "document.activeElement.tagName");
out.topPageCanReadFrame = await evaluate(page, "(() => { try { return document.getElementById('pay').contentDocument !== null; } catch { return false; } })()");
out.frameSeesFocusOn = await evaluate(
  frame,
  "({ origin: location.origin, tag: document.activeElement.tagName, autocomplete: document.activeElement.autocomplete, topOrigins: Array.from(location.ancestorOrigins) })"
);

// A: type through the top page's session (what Arden does today).
await send("Input.insertText", { text: "4242 4242 4242 4242" }, page);
await sleep(200);
out.afterTypingThroughTopPage = await evaluate(frame, "document.getElementById('cc').value");

// B: clear, then type through the frame's own session.
await evaluate(frame, "document.getElementById('cc').value = ''; document.getElementById('cc').focus(); 1");
await send("Input.insertText", { text: "4242 4242 4242 4242" }, frame);
await sleep(200);
out.afterTypingThroughFrame = await evaluate(frame, "document.getElementById('cc').value");
out.otherFieldStaysEmpty = (await evaluate(frame, "document.getElementById('other').value")) === "";
out.topPageStillCannotReadIt = !(await evaluate(page, "(() => { try { return document.getElementById('pay').contentDocument !== null; } catch { return false; } })()"));

console.log(JSON.stringify(out, null, 2));
socket.close();
chrome.kill();
frameServer.close();
shopServer.close();
