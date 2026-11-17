// Vault step 4: Arden pays with Stripe's real card frames (served by js.stripe.com) in Stripe test
// mode, in the real dev app with a throwaway profile. Stripe's public sample test key from its
// documentation and the published test card 4242 4242 4242 4242 only: no account of ours, no
// money. A scripted local model server stands in for the model.
//
//   cd apps/desktop && ARDEN_TOUCH_ID_STANDIN=approve bun run dev --ephemeral --remote-debugging-port=9336
//   node docs/vault/stripe-frame-check.mjs 9336 <output folder>
//
// Three shops, one per shape shops use (docs/vault/stripe-shop.mjs): the single Card Element, the
// split number / expiry / code Elements, and the Payment Element in deferred mode. Each Pay asks
// Stripe for a token or a payment method, so "accepted: visa ending 4242" on the page means
// Stripe's own frame got a valid card. After each checkout the tab must be handed over: the
// agent's tools are refused on it, and nothing the model read holds the number or the code.
// A screenshot of each shop after Pay is saved for the owner.
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { serveShops } from "./stripe-shop.mjs";

const PORT = Number(process.argv[2] ?? 9336);
const OUT = path.resolve(process.argv[3] ?? mkdtempSync(path.join(tmpdir(), "arden-stripe-")));
const NUMBER = "4242424242424242";
const CODE = "737";
const MODEL = `fake-agent-${Date.now()}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const ports = await serveShops();
const SHOP = Object.fromEntries(Object.entries(ports).map(([shape, port]) => [shape, `http://localhost:${port}`]));
const FIELDS = {
  card: [['"Credit or debit card number"', "number"], ['"Credit or debit card expiration date"', "expiry"], ['"Credit or debit card CVC/CVV"', "security_code"]],
  split: [['"Credit or debit card number"', "number"], ['"Credit or debit card expiration date"', "expiry"], ['"Credit or debit card CVC/CVV"', "security_code"]],
  payment: [['"Card number"', "number"], ['"Expiration date"', "expiry"], ['"Security code"', "security_code"]]
};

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
const waitFor = (ms) => () => ({ tool: "browser_wait", args: { tab_ref: memory.tab, condition: "time", value: String(ms), timeout_ms: ms + 1000 } });
const STEPS = [() => ({ tool: "vault_list", args: {} })];
for (const shape of ["card", "split", "payment"]) {
  STEPS.push(
    open(`${SHOP[shape]}/`, false),
    waitFor(6000), // Stripe.js loads its frames
    snapshot,
    payAt(SHOP[shape], "1.00"),
    snapshot, // the one snapshot before the card
    checkout(SHOP[shape], FIELDS[shape]),
    snapshot, // refused: the tab belongs to the user
    () => ({ tool: "browser_tabs", args: {} })
  );
}
const NEEDED = ["browser_tabs", "vault_list", "vault_pay", "vault_checkout", "browser_open", "browser_snapshot", "browser_wait"];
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
await api("POST", "/chat/message", { session_id: sessionId, message: "Buy the test order.", approval_mode: "ask" });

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
writeFileSync(path.join(OUT, "history.json"), JSON.stringify(history, null, 2));
writeFileSync(path.join(OUT, "model-requests.json"), JSON.stringify(modelRequests, null, 2));
// The agent's own loop: the request that carries the most tool results (the app may send other,
// shorter requests to the same model afterwards, a summary for example).
const toolCount = (body) => body.messages.filter((message) => message.role === "tool").length;
const last =
  modelRequests
    .filter((body) => Array.isArray(body.messages))
    .reduce((best, body) => (toolCount(body) >= toolCount(best) ? body : best), { messages: [] });
const toolResults = last.messages.filter((message) => message.role === "tool").map(toolText);
writeFileSync(path.join(OUT, "tool-results.txt"), toolResults.map((text, index) => `--- ${index}\n${text}`).join("\n"));
const offset = last.messages.some((message) => (message.tool_calls ?? []).some((call) => call.function?.name === "load_tools")) ? 1 : 0;
const after = (index) => toolResults[index + offset] ?? "";

// Each shop's page, as the owner sees it in the pane: what Stripe answered, and a screenshot.
const pageOf = async (shop) => {
  const target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((item) => item.type === "page" && item.url.startsWith(shop));
  if (!target) return { text: "(tab not found)" };
  const tab = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ((tab.onopen = resolve), (tab.onerror = reject)));
  let id = 0;
  const waiting = new Map();
  tab.onmessage = (message) => {
    const data = JSON.parse(message.data);
    waiting.get(data.id)?.(data.result);
  };
  const ask = (method, params = {}) =>
    new Promise((resolve) => (waiting.set(++id, resolve), tab.send(JSON.stringify({ id, method, params }))));
  let text = "";
  for (let tries = 0; tries < 20 && !text; tries++) {
    text = (await ask("Runtime.evaluate", { expression: "document.getElementById('result')?.textContent ?? ''", returnByValue: true }))?.result?.value ?? "";
    if (!text) await sleep(500);
  }
  tab.close();
  // The picture the owner's pane shows of the tab, taken the app's own way. (A screenshot through
  // the debugging port waits for a frame that a tab not on screen never paints.)
  const still = await evaluate(`window.ardenDesktop.browser.captureStill(${JSON.stringify(checkoutTab[shop])})`);
  const shot = typeof still?.data_url === "string" ? still.data_url.replace(/^data:image\/\w+;base64,/, "") : undefined;
  return { text, shot };
};

check("the run finished", JSON.stringify(history).includes('"Done."'));
const HANDED = /the tab belongs to the user now/;
for (const [index, shape] of ["card", "split", "payment"].entries()) {
  const base = 1 + index * 8;
  const paid = after(base + 5);
  const { text, shot } = await pageOf(SHOP[shape]);
  if (shot) writeFileSync(path.join(OUT, `stripe-${shape}.${/^\/9j\//.test(shot) ? "jpg" : "png"}`), Buffer.from(shot, "base64"));
  check(`${shape}: a picture of the tab as the pane shows it was saved`, shot !== undefined);
  check(`${shape}: vault_checkout typed the card into Stripe's frames and clicked Pay`, /Arden typed the card and clicked Pay/.test(paid), paid.slice(0, 200));
  check(`${shape}: Stripe accepted the card (its frame got a valid card)`, /^accepted: visa ending 4242/i.test(text), text);
  check(`${shape}: the tab is handed over; reading it is refused`, HANDED.test(after(base + 6)), after(base + 6).slice(0, 100));
  check(`${shape}: the tab list shows only a payment tab and its site`, after(base + 7).includes(`Payment tab at localhost:${ports[shape]}`));
}
const everything = JSON.stringify(modelRequests);
check("nothing the model read holds the number in any spelling", !/4242[ -]?4242[ -]?4242[ -]?4242/.test(everything));
check("no tool result the model read holds the security code", !toolResults.some((text) => new RegExp(`(?<![0-9A-Za-z])${CODE}(?![0-9A-Za-z])`).test(text)));
check("the transcript never holds the number", !/4242[ -]?4242[ -]?4242[ -]?4242/.test(JSON.stringify(history)));
writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
console.log(`${results.filter((result) => result.pass).length}/${results.length} passed; output in ${OUT}`);
socket.close();
process.exit(results.every((result) => result.pass) ? 0 : 1);
