// Drives the real Arden dev app (throwaway profile) through its debugging port and
// checks the Vault page end to end: add, list, edit, delete. Uses test values only.
import { writeFileSync } from "node:fs";

const PORT = Number(process.argv[2] ?? 9333);
const OUT = process.argv[3] ?? ".";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = targets.find((t) => t.type === "page" && t.url.endsWith("/"));
if (!page) throw new Error(`no page target: ${JSON.stringify(targets.map((t) => [t.type, t.url]))}`);
console.log("page:", page.url);

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
let nextId = 1;
const pending = new Map();
socket.onmessage = (message) => {
  const data = JSON.parse(message.data);
  const waiter = pending.get(data.id);
  if (!waiter) return;
  pending.delete(data.id);
  data.error ? waiter.reject(new Error(data.error.message)) : waiter.resolve(data.result);
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluate failed");
  return result.result.value;
};
const shot = async (name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, "base64"));
};
// Click the first visible element whose own text matches.
const clickText = (text, tag = "*") =>
  evaluate(`(() => {
    const want = ${JSON.stringify(text)};
    const nodes = [...document.querySelectorAll(${JSON.stringify(tag)})].filter((el) => {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ");
      return (own === want || el.getAttribute("aria-label") === want) && el.getClientRects().length > 0;
    });
    const el = nodes.at(-1);
    if (!el) return false;
    (el.closest("button, [role=button], a, [role=tab], [role=menuitem]") ?? el).click();
    return true;
  })()`);
const typeInto = async (label, text) => {
  const focused = await evaluate(`(() => {
    const want = ${JSON.stringify(label)};
    const inputs = [...document.querySelectorAll("input")].filter((el) => el.getClientRects().length > 0);
    const el = inputs.find((input) => input.getAttribute("aria-label") === want || input.labels?.[0]?.textContent.trim() === want || input.placeholder === want);
    if (!el) return false;
    el.focus();
    el.select();
    return true;
  })()`);
  if (!focused) throw new Error(`no input: ${label}`);
  await send("Input.insertText", { text });
};
const visibleText = () => evaluate(`document.body.innerText`);
const report = {};

await send("Page.enable");
await send("Runtime.enable");
if ((await evaluate(`(JSON.parse(localStorage.getItem("arden.desktop.prefs") ?? "{}").onboarding ?? "privacy")`)) !== "done") {
  await evaluate(`(() => { const raw = localStorage.getItem("arden.desktop.prefs"); const prefs = raw ? JSON.parse(raw) : {}; prefs.onboarding = "done"; localStorage.setItem("arden.desktop.prefs", JSON.stringify(prefs)); return true; })()`);
  await send("Page.reload");
  await sleep(4000);
}
report.bridge = await evaluate(`typeof window.ardenDesktop?.browser?.listSiteSecrets`);
report.startList = await evaluate(`window.ardenDesktop.browser.listSiteSecrets().then((r) => JSON.stringify(r))`);

// Open Settings on the Vault tab.
const key = async (k, code, vk, modifiers = 0) => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
await key("Escape", "Escape", 27);
await sleep(500);
await key(",", "Comma", 188, 4);
await sleep(1000);
let text = await visibleText();
report.settingsOpen = /Appearance/.test(text) && /Permissions/.test(text);
if (!report.settingsOpen) {
  report.arden = await clickText("Arden");
  await sleep(600);
  report.settingsByClick = await clickText("Settings");
  await sleep(1000);
  text = await visibleText();
  report.settingsOpen = /Appearance/.test(text) && /Permissions/.test(text);
}
if (!report.settingsOpen) { await shot("live-00-no-settings"); console.log(JSON.stringify(report), text.slice(0, 600)); process.exit(1); }
report.clickVault = await clickText("Vault");
await sleep(800);
await shot("live-01-vault-empty");
text = await visibleText();
report.emptyHasAddRow = /Add a password/.test(text);

// Add.
report.clickAdd = await clickText("Add", "button");
await sleep(600);
await typeInto("Site", "github.com");
await typeInto("User name", "alexmorgan");
await typeInto("Password", "test-pass-123");
await shot("live-02-add-filled");
report.eyeBefore = await evaluate(`document.querySelector('input[type=password]') !== null`);
report.clickEye = (await clickText("Show password", "button")) || (await clickText("Show", "button"));
await sleep(200);
report.eyeAfterShowsText = await evaluate(`[...document.querySelectorAll('input')].some((i) => i.value === 'test-pass-123' && i.type === 'text')`);
await shot("live-03-add-shown");
report.clickSave = await clickText("Save password", "button");
await sleep(1200);
await shot("live-04-after-add");
text = await visibleText();
report.rowShown = /github\.com/.test(text) && /alexmorgan/.test(text);
report.listAfterAdd = await evaluate(`window.ardenDesktop.browser.listSiteSecrets().then((r) => JSON.stringify(r))`);
report.listLeaksValue = /test-pass-123/.test(report.listAfterAdd);

// Refuse a non-https site.
await clickText("Add", "button");
await sleep(500);
await typeInto("Site", "http://plain.example.com");
await typeInto("Password", "x");
await clickText("Save password", "button");
await sleep(700);
await shot("live-05-http-refused");
report.httpRefusedText = (await visibleText()).split("\n").filter((line) => /https|site|address/i.test(line)).slice(0, 4);
report.listAfterHttp = await evaluate(`window.ardenDesktop.browser.listSiteSecrets().then((r) => JSON.stringify(r))`);
await clickText("Cancel", "button");
await sleep(400);

// A second password for the same site must be refused, and the first must survive.
await clickText("Add", "button");
await sleep(500);
await typeInto("Site", "github.com");
await typeInto("User name", "intruder");
await typeInto("Password", "other-pass");
await clickText("Save password", "button");
await sleep(800);
await shot("live-05b-duplicate-refused");
report.duplicateText = (await visibleText()).split("\n").filter((line) => /already has/i.test(line));
report.listAfterDuplicate = await evaluate(`window.ardenDesktop.browser.listSiteSecrets().then((r) => JSON.stringify(r))`);
await clickText("Cancel", "button");
await sleep(400);

// Edit: change the user name, leave the password.
report.openRow = await clickText("github.com");
await sleep(600);
await shot("live-06-edit");
report.editHasEye = (await evaluate(`[...document.querySelectorAll('button')].some((b) => /Show password/.test(b.getAttribute('aria-label') ?? ''))`));
report.editPasswordFieldEmpty = await evaluate(`[...document.querySelectorAll('input[type=password]')].every((i) => i.value === '')`);
await typeInto("User name", "alex2");
report.clickSaveEdit = await clickText("Save password", "button");
await sleep(1000);
report.listAfterEdit = await evaluate(`window.ardenDesktop.browser.listSiteSecrets().then((r) => JSON.stringify(r))`);
await shot("live-07-after-edit");

// Delete.
await clickText("github.com");
await sleep(600);
report.clickDelete = await clickText("Delete password", "button");
await sleep(500);
await shot("live-08-delete-confirm");
report.clickConfirm = await clickText("Delete", "button");
await sleep(1000);
report.listAfterDelete = await evaluate(`window.ardenDesktop.browser.listSiteSecrets().then((r) => JSON.stringify(r))`);
await shot("live-09-after-delete");

// The Permissions tab no longer lists passwords.
await clickText("Permissions");
await sleep(700);
report.permissionsHasPasswords = /Saved site passwords/.test(await visibleText());

console.log(JSON.stringify(report, null, 2));
socket.close();
