import { writeFileSync } from "node:fs";
import { parseJson, responseJson } from "../../tooling/json-edge.mjs"
import { EVALUATE_RESULT, INPUT_TYPE } from "./check-values.mjs"
import { CDP_TARGET_TYPE } from "../../tooling/cdp-values.mjs"

const PORT = Number(process.argv[2] ?? 9341);
const OUT = process.argv[3] ?? ".";
const KEY = "rpa_TESTKEY0123456789ABCDEFGHIJKLMNOP";
const PASSWORD = "test-pass-482-not-real";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const START_THE_APP_FIRST =
  "start the dev app first: cd apps/desktop && ARDEN_TOUCH_ID_STANDIN=approve bun run dev --ephemeral --remote-debugging-port=9341, then node docs/vault/show-saved-live-check.mjs 9341 <folder for screenshots>";
const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  .then((response) => responseJson(response))
  .catch(() => {
    throw new Error(START_THE_APP_FIRST);
  });
const page = targets.find((t) => t.type === CDP_TARGET_TYPE.page && t.url.endsWith("/"));
if (!page) throw new Error(`no page target; ${START_THE_APP_FIRST}`);
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
let nextId = 1;
const pending = new Map();
socket.onmessage = (message) => {
  const data = parseJson(message.data);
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
const click = (text) =>
  evaluate(`(() => {
    const want = ${JSON.stringify(text)};
    const el = [...document.querySelectorAll("*")].filter((node) => {
      const own = [...node.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ");
      return (own === want || node.getAttribute("aria-label") === want) && node.getClientRects().length > 0;
    }).at(-1);
    if (!el) return false;
    (el.closest("button, [role=button], a, [role=tab], [role=menuitem]") ?? el).click();
    return true;
  })()`);
const itemDialogLayoutAndSecret = () =>
  evaluate(`(() => {
    const d = [...document.querySelectorAll('[role=dialog]:not([aria-label=Settings])')].pop();
    if (!d) return null;
    const dr = d.getBoundingClientRect();
    const left = (el) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getBoundingClientRect().left - dr.left); };
    const secret = d.querySelector(".arden-field-shell input");
    return {
      title: left(d.querySelector(".surface-head__title")),
      labels: [...d.querySelectorAll("label")].map(left),
      secret: secret?.value, type: secret?.type,
      selected: secret ? secret.selectionEnd - secret.selectionStart : 0,
      focused: document.activeElement === secret, readOnly: secret?.readOnly,
      error: [...d.querySelectorAll(".arden-field-error")].map((el) => el.textContent)
    };
  })()`);
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

if ((await evaluate(`(JSON.parse(localStorage.getItem("arden.desktop.prefs") ?? "{}").onboarding ?? "privacy")`)) !== EVALUATE_RESULT.done) {
  await evaluate(`(() => { const raw = localStorage.getItem("arden.desktop.prefs"); const prefs = raw ? JSON.parse(raw) : {}; prefs.onboarding = "done"; localStorage.setItem("arden.desktop.prefs", JSON.stringify(prefs)); return true; })()`);
  await send("Page.reload");
  await sleep(4000);
}
await evaluate(`window.ardenDesktop.vault.saveKey({ name: "Runpod", value: ${JSON.stringify(KEY)}, addresses: ["api.runpod.io"] })`);
await evaluate(`window.ardenDesktop.browser.saveSiteSecret({ origin: "https://news.example.com", name: "password", value: ${JSON.stringify(PASSWORD)}, userName: "alexmorgan" })`);
const key = async (k, code, vk, modifiers = 0) => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
await key("Escape", "Escape", 27);
await sleep(500);
await key(",", "Comma", 188, 4);
await sleep(1000);
if (!(await evaluate(`document.querySelector('[role=dialog][aria-label="Settings"]') !== null`))) {
  await click("Arden");
  await sleep(600);
  await click("Settings");
  await sleep(1000);
}
check("Vault page opens", await click("Vault"));
await sleep(1200);

for (const [row, value, name] of [["Runpod", KEY, "key"], ["news.example.com", PASSWORD, "password"]]) {
  check(`${name}: row opens`, await click(row));
  await sleep(900);
  const before = await itemDialogLayoutAndSecret();
  check(`${name}: title, labels on one line`, before !== null && before.labels.every((x) => x === before.title), JSON.stringify(before));
  check(`${name}: nothing shown before the eye`, before?.secret === "" && before?.type === INPUT_TYPE.password);
  await click("Show password");
  await sleep(900);
  const shown = await itemDialogLayoutAndSecret();
  check(`${name}: the eye shows the saved value, focused, selected, read-only`, shown?.secret === value && shown?.type === INPUT_TYPE.text && shown?.selected === value.length && shown?.focused === true && shown?.readOnly === true, JSON.stringify({ ...shown, secret: shown?.secret === value ? "(the saved value)" : shown?.secret }));
  await shot(`${name}-shown`);
  await click("Hide password");
  await sleep(400);
  const hidden = await itemDialogLayoutAndSecret();
  check(`${name}: the eye hides it again`, hidden?.secret === "" && hidden?.type === INPUT_TYPE.password);
  await click("Cancel");
  await sleep(700);
}
console.log(`${results.filter(Boolean).length}/${results.length}`);
socket.close();
process.exit(results.every(Boolean) ? 0 : 1);
