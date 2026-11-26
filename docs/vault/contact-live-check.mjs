import { writeFileSync } from "node:fs";
import { parseJson, responseJson } from "../../tooling/json-edge.mjs"
import { CDP_TARGET_TYPE } from "../../tooling/cdp-values.mjs"
import { EVALUATE_RESULT } from "./check-values.mjs"

const EMPTY_LIST_JSON = "[]";
const ALEX_EMAIL = "alex@example.com";
const ALEX_PHONE = "+44 20 7946 0958";
const ALEX_COUNTRY = "United Kingdom";
const ALEX_ADDRESS_LINE2 = "Flat 2";
const ALEX_REGION = "England";

const PORT = Number(process.argv[2] ?? 9335);
const OUT = process.argv[3] ?? ".";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const START_THE_APP_FIRST =
  "start the dev app first: cd apps/desktop && bun run dev --ephemeral --remote-debugging-port=9335, then node docs/vault/contact-live-check.mjs 9335 <folder for screenshots>";
const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  .then((response) => responseJson(response))
  .catch(() => {
    throw new Error(START_THE_APP_FIRST);
  });
const page = targets.find((t) => t.type === CDP_TARGET_TYPE.page && t.url.endsWith("/"));
if (!page) throw new Error(`no page target: ${JSON.stringify(targets.map((t) => [t.type, t.url]))}`);
console.log("page:", page.url);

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
const clickLastVisibleText = (text, tag = "*") =>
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
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
};
const listContacts = () => evaluate(`window.ardenDesktop.vault.listContacts().then((r) => JSON.stringify(r))`);

await send("Page.enable");
await send("Runtime.enable");
if ((await evaluate(`(JSON.parse(localStorage.getItem("arden.desktop.prefs") ?? "{}").onboarding ?? "privacy")`)) !== EVALUATE_RESULT.done) {
  await evaluate(`(() => { const raw = localStorage.getItem("arden.desktop.prefs"); const prefs = raw ? JSON.parse(raw) : {}; prefs.onboarding = "done"; localStorage.setItem("arden.desktop.prefs", JSON.stringify(prefs)); return true; })()`);
  await send("Page.reload");
  await sleep(4000);
}
check("the bridge has the contact calls", (await evaluate(`typeof window.ardenDesktop?.vault?.listContacts`)) === EVALUATE_RESULT.function);
check("a new profile has no contact details", (await listContacts()) === EMPTY_LIST_JSON);

const key = async (k, code, vk, modifiers = 0) => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
await key("Escape", "Escape", 27);
await sleep(500);
await key(",", "Comma", 188, 4);
await sleep(1000);
if (!/Appearance/.test(await visibleText())) {
  await clickLastVisibleText("Arden");
  await sleep(600);
  await clickLastVisibleText("Settings");
  await sleep(1000);
}
await clickLastVisibleText("Vault");
await sleep(800);
await evaluate(`[...document.querySelectorAll(".layout-section__label")].find((el) => el.textContent === "Contact details")?.scrollIntoView()`);
await sleep(300);
await shot("contact-01-empty");
let text = await visibleText();
check("the section shows with its Add row", /Contact details/.test(text) && /Add contact details/.test(text));

await clickLastVisibleText("Add", "button");
await sleep(600);
const fields = {
  Name: "Alex Morgan",
  Email: "alex@example.com",
  Phone: "+44 20 7946 0958",
  "Address line 1": "12 Marsh Lane",
  City: "Bristol",
  "Postal code": "BS1 4DJ",
  Country: "United Kingdom"
};
for (const [label, value] of Object.entries(fields)) await typeInto(label, value);
await shot("contact-02-add-filled");
await clickLastVisibleText("Save details", "button");
await sleep(1200);
await shot("contact-03-after-add");
text = await visibleText();
check("the row shows the name and the address ending with the country", /Alex Morgan/.test(text) && /12 Marsh Lane, Bristol BS1 4DJ, United Kingdom/.test(text));
const added = parseJson(await listContacts());
check(
  "the bridge lists every field",
  added.length === 1 && added[0].email === ALEX_EMAIL && added[0].phone === ALEX_PHONE && added[0].country === ALEX_COUNTRY && added[0].addressLine2 === undefined,
  JSON.stringify(added)
);

await clickLastVisibleText("Add", "button");
await sleep(500);
await typeInto("Name", "Sam Lee");
await typeInto("Email", "sam.example.com");
await clickLastVisibleText("Save details", "button");
await sleep(600);
await shot("contact-04-email-refused");
check("an email without @ is refused and nothing is written", /Use an email address/.test(await visibleText()) && parseJson(await listContacts()).length === 1);
await clickLastVisibleText("Cancel", "button");
await sleep(400);

await clickLastVisibleText("Alex Morgan");
await sleep(600);
await shot("contact-05-edit");
await typeInto("Address line 2", "Flat 2");
await typeInto("State or region", "England");
await typeInto("Phone", "");
await key("Backspace", "Backspace", 8);
await sleep(100);
await clickLastVisibleText("Save details", "button");
await sleep(1000);
const edited = parseJson(await listContacts());
check(
  "an edit keeps the id, adds the new fields and removes the cleared one",
  edited.length === 1 && edited[0].id === added[0].id && edited[0].addressLine2 === ALEX_ADDRESS_LINE2 && edited[0].region === ALEX_REGION && edited[0].phone === undefined,
  JSON.stringify(edited)
);
await shot("contact-06-after-edit");
check("the row shows the edited address", /12 Marsh Lane, Flat 2, Bristol BS1 4DJ, England, United Kingdom/.test(await visibleText()));

await clickLastVisibleText("Alex Morgan");
await sleep(600);
await clickLastVisibleText("Delete details", "button");
await sleep(500);
await shot("contact-07-delete-confirm");
check("the confirm names the item", /Delete “Alex Morgan”\?/.test(await visibleText()) && /Arden can’t fill in forms with these details again\./.test(await visibleText()));
await clickLastVisibleText("Delete", "button");
await sleep(1000);
await shot("contact-08-after-delete");
check("deleting removes it", (await listContacts()) === EMPTY_LIST_JSON);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
socket.close();
process.exit(results.every(Boolean) ? 0 : 1);
