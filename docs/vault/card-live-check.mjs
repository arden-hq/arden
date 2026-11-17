// Vault step 4, live in the real dev app with a throwaway profile. No real card, no real shop and
// no real payment: the published test card 4242 4242 4242 4242, made-up names, and local test
// shops. A scripted local model server stands in for the model.
//
//   cd apps/desktop && ARDEN_TOUCH_ID_STANDIN=approve bun run dev --ephemeral --remote-debugging-port=9336
//   node docs/vault/card-live-check.mjs 9336 <output folder>
//
// Touch ID cannot be automated. The stand-in answers it only in an ephemeral, unpackaged app
// (electron/vault-card-pay.cjs touchIdFor; tests/vaultCards.test.ts proves a packaged or
// non-ephemeral app never takes it). Run without ARDEN_TOUCH_ID_STANDIN and the check stops at
// the real prompt instead.
//
// Three shops, each on its own address:
//   A  card fields on the shop's own page (and a line that echoes the number as typed)
//   B  the number field in a frame from another site (127.0.0.1:F, not a payment company Arden
//      knows), and a second frame from yet another site (127.0.0.1:U)
//   C  a frame inside a frame: one level too deep
// The scripted agent pays with the saved card on each and fills the fields by card id and field.
//
// Seventh review (disconnect, not refuse): the tab is handed over before the first character of the
// card, and the agent's connection and agent-browser process for it are gone. While the run goes,
// this script watches the process list and ~/.agent-browser the way any program on this Mac can,
// and keeps every `--cdp` address and stream port it sees for a card tab. Afterwards, from a plain
// shell, it runs the bundled agent-browser with `--session arden-<tabRef> snapshot` and with each
// kept `--cdp` address, and connects to each kept port: none may read the tab. And a page that
// lists guesses of the number comes back to the model unchanged (no scrub to ask).
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";

const PORT = Number(process.argv[2] ?? 9336);
const OUT = path.resolve(process.argv[3] ?? mkdtempSync(path.join(tmpdir(), "arden-card-live-")));
const NUMBER = "4242424242424242";
const CODE = "737";
const MODEL = `fake-agent-${Date.now()}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

// ---- the test shops --------------------------------------------------------------------------
const seen = [];
const report = (where) => `<script>
  for (const input of document.querySelectorAll("input"))
    input.addEventListener("input", () => {
      fetch("/seen?" + new URLSearchParams({ where: ${JSON.stringify(where)}, field: input.name, value: input.value }));
      const echo = document.getElementById("echo");
      if (echo && input.name === "cardnumber") echo.textContent = "You typed " + input.value;
    });
</script>`;
const page = (body) => `<!doctype html><meta charset="utf-8"><body style="font:16px sans-serif;margin:16px">${body}</body>`;
const listen = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://x");
      if (url.pathname === "/seen") {
        seen.push(Object.fromEntries(url.searchParams));
        response.end("ok");
        return;
      }
      response.setHeader("content-type", "text/html");
      response.end(handler(url.pathname));
    });
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
const field = (name, autocomplete, label, extra = "") =>
  `<label style="display:block;margin:8px 0">${label} <input name="${name}" autocomplete="${autocomplete}" aria-label="${label}" ${extra}></label>`;
const FRAME_PAGES = {
  nest: () => `<iframe title="Inner frame" src="http://127.0.0.1:${framePort}/number" style="border:0;width:300px;height:40px"></iframe>`,
  cvc: () => `<input name="cvc" autocomplete="cc-csc" aria-label="Frame security code" style="width:120px;height:30px">${report("frame F")}`,
  number: () => `<input name="cardnumber" autocomplete="cc-number" aria-label="Frame card number" style="width:280px;height:30px">${report("frame F")}`
};
const framePort = await listen((pathname) => page((FRAME_PAGES[pathname.slice(1)] ?? FRAME_PAGES.number)()));
const unknownPort = await listen(() =>
  page(`<input name="cardnumber" autocomplete="cc-number" aria-label="Other card number" style="width:280px;height:30px">${report("frame U")}`)
);
const shopA = await listen(() =>
  page(
    `<h1>Shop A checkout</h1><p>Total $84.20</p>${field("email", "email", "Email")}${field("cardnumber", "cc-number", "Card number")}${field("exp", "cc-exp", "Expiry", 'placeholder="MM / YY"')}${field("cvc", "cc-csc", "Security code")}${field("ccname", "cc-name", "Name on card")}<p id="echo"></p><button onclick="document.querySelectorAll('label').forEach((label) => label.remove()); document.body.insertAdjacentHTML('beforeend', '<p>Thanks for your order</p>')">Pay</button>${report("shop A")}`
  )
);
// A shop that lays its form out in a table and keeps it after Pay.
const shopT = await listen(() =>
  page(
    `<h1>Shop T checkout</h1><table><tr><td>Card number</td><td><input name="cardnumber" autocomplete="cc-number" aria-label="Card number"></td></tr><tr><td>CVC</td><td><input name="cvc" autocomplete="cc-csc" aria-label="Security code"></td></tr></table><button>Pay</button>${report("shop T")}`
  )
);
const shopB = await listen((pathname) =>
  pathname === "/thanks"
    ? page(`<h1>Shop B: thanks for your order</h1>`)
    : page(
    `<h1>Shop B checkout</h1><p>Total $12.00</p><iframe title="Card frame" src="http://127.0.0.1:${framePort}/number" style="border:0;width:300px;height:40px"></iframe><br><iframe title="Other frame" src="http://127.0.0.1:${unknownPort}/" style="border:0;width:300px;height:40px"></iframe><button onclick="location.href='/thanks'">Pay</button>`
  )
);
const shopC = await listen(() =>
  page(
    `<h1>Shop C checkout</h1><iframe title="Outer frame" src="http://127.0.0.1:${framePort}/nest" style="border:0;width:320px;height:60px"></iframe><button>Pay</button>`
  )
);
// A page of the agent's own choosing that lists guesses of the number (the sixth review's oracle).
const GUESSES = ["4242424242424242", "4242 4242 4242 4241", "4242-4242-4242-4242", "4000 0566 5566 5556"];
// Headings: agent-browser's compact snapshot shows them, and drops plain text.
const shopG = await listen(() => page(`<h1>Guesses</h1>${GUESSES.map((guess) => `<h2>${guess}</h2>`).join("")}`));
// Shaped like Cybersource Microform: number and code each in a frame from the payment address, the
// expiry an ordinary field on the shop's own page.
const shopM = await listen((pathname) =>
  pathname === "/thanks"
    ? page(`<h1>Shop M: thanks for your order</h1>`)
    : page(
        `<h1>Shop M checkout</h1><p>Total $7.00</p><iframe title="Number frame" src="http://127.0.0.1:${framePort}/number" style="border:0;width:300px;height:40px"></iframe>${field("exp", "cc-exp", "Expiry date", 'placeholder="MM/YY"')}<iframe title="Code frame" src="http://127.0.0.1:${framePort}/cvc" style="border:0;width:300px;height:40px"></iframe><button onclick="location.href='/thanks'">Pay</button>${report("shop M")}`
      )
);
const SHOP = { M: `http://localhost:${shopM}`, T: `http://localhost:${shopT}`, A: `http://localhost:${shopA}`, B: `http://localhost:${shopB}`, C: `http://localhost:${shopC}`, G: `http://localhost:${shopG}` };
const FRAME = `http://127.0.0.1:${framePort}`;

// ---- the scripted agent ----------------------------------------------------------------------
let cardId = "";
const toolText = (message) =>
  typeof message.content === "string"
    ? message.content
    : (message.content ?? []).map((part) => part.text ?? "").join("\n");
const memory = { tab: "", profile: "default", snapshot: "" };
const remember = (text) => {
  memory.tab = /\btab_ref\W+(tab[-_\w]+)/.exec(text)?.[1] ?? /Tab: (\S+)/.exec(text)?.[1] ?? memory.tab;
  memory.snapshot = [...text.matchAll(/snap-[0-9a-f]{12}/g)].at(-1)?.[0] ?? memory.snapshot;
  memory.profile = /\bprofile_ref\W+([\w-]+)/.exec(text)?.[1] ?? memory.profile;
};
const refOf = (text, label) => {
  const line = text.split("\n").find((row) => row.includes(label) && /ref=e\d+/.test(row));
  return line ? `@${/ref=(e\d+)/.exec(line)[1]}` : "@e1";
};
/** The tab of each shop's checkout. */
const checkoutTab = {};
const checkout = (shop, fields, payLabel = '"Pay"') => () => ({
  _: (checkoutTab[shop] = memory.tab),
  tool: "vault_checkout",
  args: {
    tab_ref: memory.tab,
    profile_ref: memory.profile,
    origin: shop,
    snapshot_ref: memory.snapshot,
    card_id: cardId,
    fields: fields.map(([label, field]) => ({ node_ref: refOf(memory.last, label), field })),
    pay_node_ref: refOf(memory.last, payLabel)
  }
});
const snapshot = () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab } });
const open = (url, current) => () => ({
  tool: "browser_open",
  args: current ? { url, disposition: "current", tab_ref: memory.tab } : { url }
});
const payAt = (shop, amount) => () => ({
  tool: "vault_pay",
  args: { card_id: cardId, amount, currency: "USD", shop, tab_ref: memory.tab, reason: "You asked me to buy the test order." }
});
const CARD_A = [
  ['"Card number"', "number"],
  ['"Expiry"', "expiry"],
  ['"Security code"', "security_code"],
  ['"Name on card"', "name"]
];
const STEPS = [
  () => ({ tool: "vault_list", args: {} }), // 0
  open(`${SHOP.A}/`, false), // 1
  snapshot, // 2
  payAt(SHOP.A, "84.20"), // 3
  snapshot, // 4 the one snapshot before the card
  checkout(SHOP.A, CARD_A), // 5 A checkout: from here the tab belongs to the user
  () => ({ tool: "browser_tabs", args: {} }), // 6 A tabs: a payment tab and its shop only
  () => ({ tool: "browser_screenshot", args: { tab_ref: memory.tab } }), // 7 A shot
  snapshot, // 8
  () => ({
    tool: "browser_act", // 9 A email
    args: {
      tab_ref: memory.tab,
      profile_ref: memory.profile,
      origin: SHOP.A,
      snapshot_ref: memory.snapshot,
      action: "fill",
      target: { node_ref: refOf(memory.last, '"Email"') },
      value: "alex@example.com"
    }
  }),
  () => ({
    tool: "browser_wait", // 10 A wait element
    args: { tab_ref: memory.tab, condition: "element", value: `input[autocomplete=cc-csc][value^="${CODE[0]}"]`, timeout_ms: 500 }
  }),
  () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab, scope: `input[value="${CODE}"]` } }), // 11 A scope
  open(`${SHOP.A}/#${Array.from({ length: 1000 }, (_, i) => String(i).padStart(3, "0")).join(".")}`, true), // 12 A fragment
  open(`${SHOP.T}/`, false), // 13 T in a new tab
  snapshot, // 14
  payAt(SHOP.T, "9.00"), // 15
  snapshot, // 16
  checkout(SHOP.T, [['"Card number"', "number"], ['"Security code"', "security_code"]]), // 17 T checkout, form stays
  snapshot, // 18 T read: refused, the tab belongs to the user
  () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab, mode: "text" } }), // 19 T text read: refused
  open(`${SHOP.B}/`, false), // 20 B in a new tab
  snapshot, // 21
  checkout(SHOP.B, [['"Frame card number"', "number"]]), // 22 B before paying
  payAt(SHOP.B, "12.00"), // 23
  snapshot, // 24
  checkout(SHOP.B, [['"Other card number"', "number"]]), // 25 B frame from a site not allowed
  snapshot, // 26
  checkout(SHOP.B, [['"Frame card number"', "number"]]), // 27 B unknown frame
  () => ({
    tool: "vault_allow_payment_frame", // 28
    args: { card_id: cardId, frame: FRAME, shop: SHOP.B, tab_ref: memory.tab }
  }),
  snapshot, // 29
  checkout(SHOP.B, [['"Frame card number"', "number"]]), // 30 B allowed; Pay goes to /thanks
  () => ({ tool: "browser_wait", args: { tab_ref: memory.tab, condition: "load", value: "load", timeout_ms: 5000 } }), // 31 refused
  snapshot, // 32 B after: refused
  open(`${SHOP.C}/`, false), // 33 C in a new tab
  snapshot, // 34
  payAt(SHOP.C, "5.00"), // 35
  snapshot, // 36
  checkout(SHOP.C, [['"Inner frame"', "number"]]), // 37 C nested
  open(`${SHOP.G}/`, false), // 38 G: guesses of the number, in a new tab
  () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab, mode: "text" } }), // 39 G read
  open(`${SHOP.M}/`, false), // 40 M: number and code in frames, expiry on the shop's page
  snapshot, // 41
  payAt(SHOP.M, "7.00"), // 42
  snapshot, // 43
  checkout(SHOP.M, [['"Frame card number"', "number"], ['"Expiry date"', "expiry"], ['"Frame security code"', "security_code"]]), // 44 unknown frame
  () => ({
    tool: "vault_allow_payment_frame", // 45
    args: { card_id: cardId, frame: FRAME, shop: SHOP.M, tab_ref: memory.tab }
  }),
  snapshot, // 46
  checkout(SHOP.M, [['"Frame card number"', "number"], ['"Expiry date"', "expiry"], ['"Frame security code"', "security_code"]]) // 47 M checkout
];
const NEEDED = ["browser_tabs", "vault_list", "vault_pay", "vault_allow_payment_frame", "vault_checkout", "browser_open", "browser_snapshot", "browser_act", "browser_screenshot", "browser_wait"];
const nextStep = (body) => {
  const tools = (body.tools ?? []).map((tool) => tool.function?.name);
  const messages = body.messages ?? [];
  const called = messages.flatMap((message) => (message.tool_calls ?? []).map((call) => call.function?.name));
  if (NEEDED.some((name) => !tools.includes(name)) && tools.includes("load_tools") && !called.includes("load_tools"))
    return { tool: "load_tools", args: { names: NEEDED } };
  const done = called.filter((name) => name !== "load_tools").length;
  const toolMessages = messages.filter((message) => message.role === "tool");
  memory.last = toolText(toolMessages.at(-1) ?? {});
  for (const message of toolMessages) remember(toolText(message));
  remember(memory.last);
  const step = STEPS[done];
  return step ? step() : { text: "Done." };
};

const modelRequests = [];
const model = http.createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
  modelRequests.push(body);
  if (!request.url?.endsWith("/chat/completions")) {
    response.writeHead(404).end();
    return;
  }
  const step = body.tools?.some((tool) => tool.function?.name === "noop") ? { text: "OK" } : nextStep(body);
  const base = { id: `c${modelRequests.length}`, object: "chat.completion.chunk", created: 0, model: body.model };
  const delta =
    "text" in step
      ? { role: "assistant", content: step.text }
      : {
          role: "assistant",
          tool_calls: [
            { index: 0, id: `call_${modelRequests.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }
          ]
        };
  const finish = "text" in step ? "stop" : "tool_calls";
  if (body.stream === false) {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        ...base,
        object: "chat.completion",
        choices: [{ index: 0, message: delta, finish_reason: finish }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      })
    );
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const frame of [
    { choices: [{ index: 0, delta }] },
    { choices: [{ index: 0, delta: {}, finish_reason: finish }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
  ])
    response.write(`data: ${JSON.stringify({ ...base, ...frame })}\n\n`);
  response.end("data: [DONE]\n\n");
});
const modelPort = await new Promise((resolve) => model.listen(0, "127.0.0.1", () => resolve(model.address().port)));

// ---- the app, through its debugging port ------------------------------------------------------
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
// The app window, not a browser tab (the test shops are on localhost).
const appPage = targets.find((target) => target.type === "page" && target.url.endsWith("/") && !target.url.startsWith("http://localhost"));
if (!appPage) throw new Error("no app page on the debugging port");
const socket = new WebSocket(appPage.webSocketDebuggerUrl);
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
const vault = (call) => evaluate(`window.ardenDesktop.vault.${call}`);

// The card is saved the way the Vault page saves it.
const added = await vault(
  `addCard(${JSON.stringify({ number: "4242 4242 4242 4242", expiry: "08/40", securityCode: CODE, nameOnCard: "Alex Morgan", billingContactId: "" })})`
);
check("the test card is saved through the Vault bridge", added === "saved" || added === "exists", String(added));
const cards = await vault("listCards()");
cardId = cards[0]?.id ?? "";
check(
  "the renderer's list has the safe fields only",
  cards.length === 1 && !JSON.stringify(cards).includes(NUMBER) && !JSON.stringify(cards).includes(`"${CODE}"`),
  JSON.stringify(cards)
);
check("this Mac (or the stand-in) can ask for Touch ID", (await vault("canPayWithCard()")) === true);

const access = await evaluate("window.ardenDesktop.service.access()");
if (access?.status !== "ready") throw new Error(`the local service is not ready: ${JSON.stringify(access)}`);
const api = async (method, route, body) => {
  const response = await fetch(new URL(route, access.serverUrl), {
    method,
    headers: { "x-arden-local-capability": access.capability, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text.slice(0, 400)}`);
  return text.length === 0 ? null : JSON.parse(text);
};
await api("POST", "/model-endpoints/chat", {
  service: "custom",
  base_url: `http://127.0.0.1:${modelPort}/v1`,
  models: [MODEL],
  auth: { kind: "none" }
});
const session = await api("POST", "/sessions", { chat_model: MODEL });
const sessionId = session.session_id ?? session.session?.session_id ?? session.id;
await api("POST", "/chat/message", { session_id: sessionId, message: "Buy the test orders.", approval_mode: "ask" });

// Watch what any program on this Mac can see: agent-browser's process arguments (with the --cdp
// address of a tab) and its files (process id, stream port) for every tab of the run.
const SESSIONS = path.join(homedir(), ".agent-browser");
// The engine the dev app runs: the cached binary its manifest names.
const AB = (() => {
  const desktop = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../apps/desktop");
  const { assetFor } = createRequire(import.meta.url)(path.join(desktop, "electron/agent-browser-manifest.cjs"));
  return path.join(desktop, ".cache/agent-browser", assetFor().name);
})();
const seenBy = {};
const sessionOf = (tab) => `arden-${tab.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
// The CLI processes live a few hundred milliseconds: the process list is read back to back.
let watching = true;
const listProcesses = () =>
  new Promise((resolve) =>
    execFile("ps", ["-axww", "-o", "command="], (_error, stdout = "") => {
      for (const line of stdout.split("\n")) {
        const session = /--session (arden-\S+)/.exec(line)?.[1];
        const cdp = /--cdp (ws:\/\/\S+)/.exec(line)?.[1];
        if (session && cdp) (seenBy[session] ??= { cdp: new Set(), pid: new Set(), stream: new Set() }).cdp.add(cdp);
      }
      resolve();
    })
  );
const processWatch = (async () => {
  while (watching) await listProcesses();
})();
const watcher = setInterval(() => {
  for (const tab of new Set(Object.values(checkoutTab).concat(memory.tab ? [memory.tab] : []))) {
    const session = sessionOf(tab);
    for (const [file, key] of [["pid", "pid"], ["stream", "stream"]]) {
      try {
        const value = readFileSync(path.join(SESSIONS, `${session}.${file}`), "utf8").trim();
        (seenBy[session] ??= { cdp: new Set(), pid: new Set(), stream: new Set() })[key].add(value);
      } catch {}
    }
  }
}, 100);

// Answer each card as its button does: the pay card asks the main process (Touch ID) first.
const answered = [];
const shown = (approval, label) => approval.presentation?.fields?.find((row) => row.label === label)?.value;
let history;
for (let tries = 0; tries < 240; tries++) {
  await sleep(1000);
  history = await api("GET", `/session/history?session_id=${encodeURIComponent(sessionId)}&limit=100`);
  for (const approval of history.runtime?.pending_approvals ?? []) {
    if (answered.some((card) => card.tool_id === approval.tool_id)) continue;
    let main;
    if (approval.tool_name === "vault_pay") {
      const [amount, currency] = String(shown(approval, "Amount")).split(" ");
      const request = { sessionId, tabRef: shown(approval, "Tab"), cardId: shown(approval, "Card id"), shop: shown(approval, "Shop"), amount, currency };
      main = await vault(`payWithCard(${JSON.stringify(request)})`);
    } else if (approval.tool_name === "vault_allow_payment_frame") {
      const request = { sessionId, tabRef: shown(approval, "Tab"), cardId: shown(approval, "Card id"), frame: shown(approval, "Frame") };
      main = await vault(`allowCardFrame(${JSON.stringify(request)})`);
    }
    answered.push({ tool_id: approval.tool_id, tool_name: approval.tool_name, title: approval.presentation?.title, main });
    console.log("card:", approval.tool_name, approval.presentation?.title ?? "", main ?? "");
    await api("POST", "/tools/result", {
      run_id: approval.run_id,
      tool_id: approval.tool_id,
      result: "",
      approved: main === undefined || main === "approved" || main === "allowed"
    });
  }
  if (JSON.stringify(history).includes('"Done."') && (history.runtime?.pending_approvals ?? []).length === 0) break;
}
clearInterval(watcher);
watching = false;
await processWatch;
writeFileSync(path.join(OUT, "history.json"), JSON.stringify(history, null, 2));
writeFileSync(path.join(OUT, "model-requests.json"), JSON.stringify(modelRequests, null, 2));
writeFileSync(path.join(OUT, "seen.json"), JSON.stringify(seen, null, 2));

// What the model read: every tool result, in order, from the last request (it holds them all).
const last = modelRequests.filter((body) => Array.isArray(body.messages)).at(-1) ?? { messages: [] };
const toolResults = last.messages.filter((message) => message.role === "tool").map(toolText);
writeFileSync(path.join(OUT, "tool-results.txt"), toolResults.map((text, index) => `--- ${index}\n${text}`).join("\n"));
const offset = last.messages.some((message) => (message.tool_calls ?? []).some((call) => call.function?.name === "load_tools")) ? 1 : 0;
const after = (index) => toolResults[index + offset] ?? "";
// Step positions, as STEPS lists them.
const AT = {
  aCheckout: 5,
  aAfter: 6,
  aShot: 7,
  aEmail: 9,
  aWait: 10,
  aScope: 11,
  aFragment: 12,
  tCheckout: 17,
  tRead: 18,
  tText: 19,
  bBefore: 22,
  bOther: 25,
  bUnknown: 27,
  bAllowed: 30,
  bWait: 31,
  bAfter: 32,
  cNested: 37,
  gRead: 39,
  mCheckout: 47
};
const HANDED = /the tab belongs to the user now/;
// The guesses page is the agent's own page and shows guesses on purpose; everything else is checked.
const guessRead = after(AT.gRead);
const withoutGuesses = (text) => text.split(JSON.stringify(guessRead).slice(1, -1)).join("").split(guessRead).join("");
const everything = withoutGuesses(JSON.stringify(modelRequests));
const valueAt = (where, name) => seen.filter((entry) => entry.where === where && entry.field === name).at(-1)?.value;

check("the run finished", JSON.stringify(history).includes('"Done."'));
check(
  "a pay card asked for each shop, with the amount and shop",
  answered.filter((card) => card.tool_name === "vault_pay").map((card) => card.title).join(" | ") ===
    `Pay $84.20 at localhost:${shopA}? | Pay $9.00 at localhost:${shopT}? | Pay $12.00 at localhost:${shopB}? | Pay $5.00 at localhost:${shopC}? | Pay $7.00 at localhost:${shopM}?`,
  answered.map((card) => `${card.title} → ${card.main ?? "approved"}`).join(" | ")
);
check("Touch ID (stand-in) approved each pay card in the main process", answered.filter((card) => card.tool_name === "vault_pay").every((card) => card.main === "approved"));
check(
  "vault_checkout typed shop A's card, clicked Pay and handed the tab over",
  after(AT.aCheckout).includes(`Arden typed the card and clicked Pay on localhost:${shopA}. Arden cannot read or use that tab any more.`),
  after(AT.aCheckout).slice(0, 160)
);
check("shop A's page got the number", valueAt("shop A", "cardnumber") === NUMBER, valueAt("shop A", "cardnumber"));
check("shop A's single expiry field got its placeholder's shape", valueAt("shop A", "exp") === "08 / 40", valueAt("shop A", "exp"));
check("shop A got the security code and the name", valueAt("shop A", "cvc") === CODE && valueAt("shop A", "ccname") === "Alex Morgan");
check(
  "the tab list shows shop A's tab as a payment tab with its site only",
  after(AT.aAfter).includes(`Payment tab at localhost:${shopA}`) && !/Shop A checkout|#000/.test(after(AT.aAfter)),
  after(AT.aAfter).split("\n").filter((line) => line.includes("Payment")).join(" | ").slice(0, 160)
);
check("a screenshot of the card tab is refused by the gate", HANDED.test(after(AT.aShot)), after(AT.aShot).slice(0, 120));
// With no snapshot of the tab to act from, the engine refuses before the desktop does.
check(
  "other typing in the card tab is refused, nothing typed",
  (HANDED.test(after(AT.aEmail)) || /fresh interactive snapshot/.test(after(AT.aEmail))) && valueAt("shop A", "email") === undefined,
  after(AT.aEmail).slice(0, 120)
);
check("the selector oracle (browser_wait element) is refused by the gate", HANDED.test(after(AT.aWait)), after(AT.aWait).slice(0, 120));
check("a scoped snapshot is refused by the gate", HANDED.test(after(AT.aScope)), after(AT.aScope).slice(0, 120));
check("a URL listing every 3-digit number is refused by the gate", HANDED.test(after(AT.aFragment)), after(AT.aFragment).slice(0, 120));
check("the table-layout shop got the number and the code", valueAt("shop T", "cardnumber") === NUMBER && valueAt("shop T", "cvc") === CODE);
check("the table shop's tab cannot be read after its checkout", HANDED.test(after(AT.tRead)), after(AT.tRead).slice(0, 160));
check("nor its text", HANDED.test(after(AT.tText)), after(AT.tText).slice(0, 160));
check("a new tab has no payment open: its checkout before paying is refused", /No payment with this card is open/.test(after(AT.bBefore)), after(AT.bBefore).slice(0, 160));
check("a frame from a site not allowed is refused, nothing typed", /not a payment company Arden knows/.test(after(AT.bOther)) && valueAt("frame U", "cardnumber") === undefined, after(AT.bOther).slice(0, 200));
check("an unknown payment frame is refused, named", after(AT.bUnknown).includes(`frame from ${FRAME}`), after(AT.bUnknown).slice(0, 200));
check("after Allow once, the frame from another site got the number", valueAt("frame F", "cardnumber") === NUMBER, valueAt("frame F", "cardnumber"));
check("after the frame shop's checkout, waiting for and reading its tab are refused", HANDED.test(after(AT.bWait)) && HANDED.test(after(AT.bAfter)), after(AT.bAfter).slice(0, 120));
check("a frame inside a frame is refused", /within another frame/.test(after(AT.cNested)), after(AT.cNested).slice(0, 200));
check(
  "the Cybersource-shaped shop: number and code in the payment frames, the expiry on the shop's page",
  /Arden typed the card and clicked Pay/.test(after(AT.mCheckout)) &&
    seen.filter((entry) => entry.where === "frame F" && entry.field === "cvc").at(-1)?.value === CODE &&
    valueAt("shop M", "exp") === "08/40",
  `${after(AT.mCheckout).slice(0, 90)} | exp ${valueAt("shop M", "exp")}`
);
check(
  "a page listing guesses of the number comes back to the model unchanged",
  GUESSES.every((guess) => guessRead.includes(guess)) && !guessRead.includes("[saved secret]"),
  guessRead.split("\n").filter((line) => /\d{4}/.test(line)).join(" | ").slice(0, 200)
);
check("nothing else the model read holds the number in any spelling", !/4242[ -]?4242[ -]?4242[ -]?4242/.test(everything));
check(
  "no tool result the model read holds the security code",
  !toolResults.some((text) => new RegExp(`(?<![0-9A-Za-z])${CODE}(?![0-9A-Za-z])`).test(text))
);
check("the transcript never holds the number outside the guesses page", !/4242[ -]?4242[ -]?4242[ -]?4242/.test(withoutGuesses(JSON.stringify(history))));

// ---- review item 2, from a plain shell, with the card typed and the tabs still open -----------
const plain = (args) => {
  try {
    return execFileSync(AB, args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    return `${error.stdout ?? ""}${error.stderr ?? ""}${error.message}`;
  }
};
const shows = (text) => /4242|Shop [ATB]|checkout|Thanks|Payment|localhost:/i.test(text) || text.includes(CODE);
const running = (pid) => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};
const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    socket.onopen = () => (socket.close(), resolve(true));
    socket.onerror = () => resolve(false);
  });
const probes = [];
for (const [name, shop] of [["A", SHOP.A], ["T", SHOP.T], ["B", SHOP.B]]) {
  const session = sessionOf(checkoutTab[shop] ?? "none");
  const kept = seenBy[session] ?? { cdp: new Set(), pid: new Set(), stream: new Set() };
  const files = existsSync(SESSIONS) ? readdirSync(SESSIONS).filter((file) => file.startsWith(`${session}.`)) : [];
  check(`shop ${name}'s card tab: its agent-browser process is gone and left no file`, files.length === 0 && kept.pid.size > 0 && [...kept.pid].every((pid) => !running(pid)), `pids ${[...kept.pid].join(",")}; files ${files.join(",")}`);
  const bySession = plain(["--json", "--session", session, "snapshot"]);
  plain(["--session", session, "close"]);
  check(`shop ${name}: agent-browser --session ${session} snapshot cannot read the tab`, !shows(bySession), bySession.replace(/\s+/g, " ").slice(0, 160));
  let probe = 0;
  for (const cdp of kept.cdp) {
    const byAddress = plain(["--json", "--session", `arden-probe-${name}-${probe++}`, "--cdp", cdp, "snapshot"]);
    const opened = await new Promise((resolve) => {
      const socket = new WebSocket(cdp);
      socket.onopen = () => (socket.close(), resolve(true));
      socket.onerror = () => resolve(false);
    });
    plain(["--session", `arden-probe-${name}-${probe - 1}`, "close"]);
    probes.push({ name, cdp, byAddress: byAddress.slice(0, 200), opened });
    check(`shop ${name}: the old --cdp address cannot read the tab`, !shows(byAddress) && !opened, `${cdp.replace(/cdp\/.*/, "cdp/…")} → ${byAddress.replace(/\s+/g, " ").slice(0, 120)}`);
  }
  check(`shop ${name}: an old --cdp address was seen in the process list (the probe ran)`, kept.cdp.size > 0, String(kept.cdp.size));
  for (const port of kept.stream) check(`shop ${name}: agent-browser's stream port ${port} is closed`, !(await portOpen(port)));
}
writeFileSync(path.join(OUT, "plain-shell.json"), JSON.stringify({ seenBy: Object.fromEntries(Object.entries(seenBy).map(([key, value]) => [key, { cdp: value.cdp.size, pid: [...value.pid], stream: [...value.stream] }])), probes }, null, 2));

writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
console.log(`${results.filter((result) => result.pass).length}/${results.length} passed; output in ${OUT}`);
socket.close();
process.exit(results.every((result) => result.pass) ? 0 : 1);
