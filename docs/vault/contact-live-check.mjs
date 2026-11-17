// Drives the real Arden dev app (throwaway profile) through its debugging port and checks the
// Vault's Contact details end to end: add, list, edit, delete, through the page and the bridge.
// Run: bun run dev --ephemeral --remote-debugging-port=9335 (apps/desktop), then
//   node docs/vault/contact-live-check.mjs 9335 <folder for screenshots>
// Uses made-up test details only.
import { writeFileSync } from "node:fs";

const PORT = Number(process.argv[2] ?? 9335);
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
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
};
const listContacts = () => evaluate(`window.ardenDesktop.vault.listContacts().then((r) => JSON.stringify(r))`);

await send("Page.enable");
await send("Runtime.enable");
if ((await evaluate(`(JSON.parse(localStorage.getItem("arden.desktop.prefs") ?? "{}").onboarding ?? "privacy")`)) !== "done") {
  await evaluate(`(() => { const raw = localStorage.getItem("arden.desktop.prefs"); const prefs = raw ? JSON.parse(raw) : {}; prefs.onboarding = "done"; localStorage.setItem("arden.desktop.prefs", JSON.stringify(prefs)); return true; })()`);
  await send("Page.reload");
  await sleep(4000);
}
check("the bridge has the contact calls", (await evaluate(`typeof window.ardenDesktop?.vault?.listContacts`)) === "function");
check("a new profile has no contact details", (await listContacts()) === "[]");

const key = async (k, code, vk, modifiers = 0) => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
await key("Escape", "Escape", 27);
await sleep(500);
await key(",", "Comma", 188, 4);
await sleep(1000);
if (!/Appearance/.test(await visibleText())) {
  await clickText("Arden");
  await sleep(600);
  await clickText("Settings");
  await sleep(1000);
}
await clickText("Vault");
await sleep(800);
await evaluate(`[...document.querySelectorAll(".layout-section__label")].find((el) => el.textContent === "Contact details")?.scrollIntoView()`);
await sleep(300);
await shot("contact-01-empty");
let text = await visibleText();
check("the section shows with its Add row", /Contact details/.test(text) && /Add contact details/.test(text));

// Add. The Add button of this section is the last one on the page.
await clickText("Add", "button");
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
await clickText("Save details", "button");
await sleep(1200);
await shot("contact-03-after-add");
text = await visibleText();
check("the row shows the name and the address ending with the country", /Alex Morgan/.test(text) && /12 Marsh Lane, Bristol BS1 4DJ, United Kingdom/.test(text));
const added = JSON.parse(await listContacts());
check(
  "the bridge lists every field",
  added.length === 1 && added[0].email === "alex@example.com" && added[0].phone === "+44 20 7946 0958" && added[0].country === "United Kingdom" && added[0].addressLine2 === undefined,
  JSON.stringify(added)
);

// A refused email keeps Save from writing.
await clickText("Add", "button");
await sleep(500);
await typeInto("Name", "Sam Lee");
await typeInto("Email", "sam.example.com");
await clickText("Save details", "button");
await sleep(600);
await shot("contact-04-email-refused");
check("an email without @ is refused and nothing is written", /Use an email address/.test(await visibleText()) && JSON.parse(await listContacts()).length === 1);
await clickText("Cancel", "button");
await sleep(400);

// Edit: add line 2 and the region, clear the phone.
await clickText("Alex Morgan");
await sleep(600);
await shot("contact-05-edit");
await typeInto("Address line 2", "Flat 2");
await typeInto("State or region", "England");
await typeInto("Phone", "");
await key("Backspace", "Backspace", 8);
await sleep(100);
await clickText("Save details", "button");
await sleep(1000);
const edited = JSON.parse(await listContacts());
check(
  "an edit keeps the id, adds the new fields and removes the cleared one",
  edited.length === 1 && edited[0].id === added[0].id && edited[0].addressLine2 === "Flat 2" && edited[0].region === "England" && edited[0].phone === undefined,
  JSON.stringify(edited)
);
await shot("contact-06-after-edit");
check("the row shows the edited address", /12 Marsh Lane, Flat 2, Bristol BS1 4DJ, England, United Kingdom/.test(await visibleText()));

// Delete.
await clickText("Alex Morgan");
await sleep(600);
await clickText("Delete details", "button");
await sleep(500);
await shot("contact-07-delete-confirm");
check("the confirm names the item", /Delete “Alex Morgan”\?/.test(await visibleText()) && /Arden can’t fill in forms with these details again\./.test(await visibleText()));
await clickText("Delete", "button");
await sleep(1000);
await shot("contact-08-after-delete");
check("deleting removes it", (await listContacts()) === "[]");

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
socket.close();
process.exit(results.every(Boolean) ? 0 : 1);
