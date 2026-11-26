import http from "node:http";
import { parseJson } from "../../tooling/json-edge.mjs"
import { TOOL_NAME, CHAT_ROLE } from "./check-values.mjs"
import { CODE } from "./card-live-common.mjs"
import { FRAME, SHOP, cardId, field } from "./card-live-shops.mjs"

export const toolText = (message) =>
  typeof message.content === "string"
    ? message.content
    : (message.content ?? []).map((part) => part.text ?? "").join("\n");

export const memory = { tab: "", profile: "default", snapshot: "" };

const remember = (text) => {
  memory.tab = /\btab_ref\W+(tab[-_\w]+)/.exec(text)?.[1] ?? /Tab: (\S+)/.exec(text)?.[1] ?? memory.tab;
  memory.snapshot = [...text.matchAll(/snap-[0-9a-f]{12}/g)].at(-1)?.[0] ?? memory.snapshot;
  memory.profile = /\bprofile_ref\W+([\w-]+)/.exec(text)?.[1] ?? memory.profile;
};

const refOf = (text, label) => {
  const line = text.split("\n").find((row) => row.includes(label) && /ref=e\d+/.test(row));
  return line ? `@${/ref=(e\d+)/.exec(line)[1]}` : "@e1";
};

export const checkoutTab = {};

export const checkout = (shop, fields, payLabel = '"Pay"') => () => ({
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

export const snapshot = () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab } });

export const open = (url, current) => () => ({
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
  ["list", () => ({ tool: "vault_list", args: {} })],
  ["aOpen", open(`${SHOP.A}/`, false)],
  ["aSnapshot", snapshot],
  ["aPay", payAt(SHOP.A, "84.20")],
  ["aOnlySnapshotBeforeCard", snapshot],
  ["aCheckout", checkout(SHOP.A, CARD_A)],
  ["aTabs", () => ({ tool: "browser_tabs", args: {} })],
  ["aShot", () => ({ tool: "browser_screenshot", args: { tab_ref: memory.tab } })],
  ["aSnapshotAfterCheckout", snapshot],
  [
    "aEmail",
    () => ({
      tool: "browser_act",
      args: {
        tab_ref: memory.tab,
        profile_ref: memory.profile,
        origin: SHOP.A,
        snapshot_ref: memory.snapshot,
        action: "fill",
        target: { node_ref: refOf(memory.last, '"Email"') },
        value: "alex@example.com"
      }
    })
  ],
  [
    "aWait",
    () => ({
      tool: "browser_wait",
      args: { tab_ref: memory.tab, condition: "element", value: `input[autocomplete=cc-csc][value^="${CODE[0]}"]`, timeout_ms: 500 }
    })
  ],
  ["aScope", () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab, scope: `input[value="${CODE}"]` } })],
  ["aFragment", open(`${SHOP.A}/#${Array.from({ length: 1000 }, (_, i) => String(i).padStart(3, "0")).join(".")}`, true)],
  ["tOpenInNewTab", open(`${SHOP.T}/`, false)],
  ["tSnapshot", snapshot],
  ["tPay", payAt(SHOP.T, "9.00")],
  ["tOnlySnapshotBeforeCard", snapshot],
  ["tCheckoutFormStays", checkout(SHOP.T, [['"Card number"', "number"], ['"Security code"', "security_code"]])],
  ["tRead", snapshot],
  ["tText", () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab, mode: "text" } })],
  ["bOpenInNewTab", open(`${SHOP.B}/`, false)],
  ["bSnapshot", snapshot],
  ["bCheckoutBeforePaying", checkout(SHOP.B, [['"Frame card number"', "number"]])],
  ["bPay", payAt(SHOP.B, "12.00")],
  ["bSnapshotAfterPay", snapshot],
  ["bOtherSiteFrame", checkout(SHOP.B, [['"Other card number"', "number"]])],
  ["bSnapshotBeforeUnknownFrame", snapshot],
  ["bUnknownFrame", checkout(SHOP.B, [['"Frame card number"', "number"]])],
  ["bAllowFrame", () => ({ tool: "vault_allow_payment_frame", args: { card_id: cardId, frame: FRAME, shop: SHOP.B, tab_ref: memory.tab } })],
  ["bSnapshotAfterAllow", snapshot],
  ["bCheckoutPayGoesToThanks", checkout(SHOP.B, [['"Frame card number"', "number"]])],
  ["bWait", () => ({ tool: "browser_wait", args: { tab_ref: memory.tab, condition: "load", value: "load", timeout_ms: 5000 } })],
  ["bReadAfterCheckout", snapshot],
  ["cOpenInNewTab", open(`${SHOP.C}/`, false)],
  ["cSnapshot", snapshot],
  ["cPay", payAt(SHOP.C, "5.00")],
  ["cSnapshotAfterPay", snapshot],
  ["cNested", checkout(SHOP.C, [['"Inner frame"', "number"]])],
  ["gOpenGuessesInNewTab", open(`${SHOP.G}/`, false)],
  ["gRead", () => ({ tool: "browser_snapshot", args: { tab_ref: memory.tab, mode: "text" } })],
  ["mOpenFramesForNumberAndCode", open(`${SHOP.M}/`, false)],
  ["mSnapshot", snapshot],
  ["mPay", payAt(SHOP.M, "7.00")],
  ["mSnapshotAfterPay", snapshot],
  ["mUnknownFrame", checkout(SHOP.M, [['"Frame card number"', "number"], ['"Expiry date"', "expiry"], ['"Frame security code"', "security_code"]])],
  ["mAllowFrame", () => ({ tool: "vault_allow_payment_frame", args: { card_id: cardId, frame: FRAME, shop: SHOP.M, tab_ref: memory.tab } })],
  ["mSnapshotAfterAllow", snapshot],
  ["mCheckout", checkout(SHOP.M, [['"Frame card number"', "number"], ['"Expiry date"', "expiry"], ['"Frame security code"', "security_code"]])]
];

export const AT = Object.fromEntries(STEPS.map(([name], index) => [name, index]));

const NEEDED = ["browser_tabs", "vault_list", "vault_pay", "vault_allow_payment_frame", "vault_checkout", "browser_open", "browser_snapshot", "browser_act", "browser_screenshot", "browser_wait"];

const nextStep = (body) => {
  const tools = (body.tools ?? []).map((tool) => tool.function?.name);
  const messages = body.messages ?? [];
  const called = messages.flatMap((message) => (message.tool_calls ?? []).map((call) => call.function?.name));
  if (NEEDED.some((name) => !tools.includes(name)) && tools.includes("load_tools") && !called.includes("load_tools"))
    return { tool: "load_tools", args: { names: NEEDED } };
  const done = called.filter((name) => name !== TOOL_NAME.loadTools).length;
  const toolMessages = messages.filter((message) => message.role === CHAT_ROLE.tool);
  memory.last = toolText(toolMessages.at(-1) ?? {});
  for (const message of toolMessages) remember(toolText(message));
  remember(memory.last);
  const step = STEPS[done]?.[1];
  return step ? step() : { text: "Done." };
};

export const modelRequests = [];

export const model = http.createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length === 0 ? {} : parseJson(Buffer.concat(chunks).toString("utf8"));
  modelRequests.push(body);
  if (!request.url?.endsWith("/chat/completions")) {
    response.writeHead(404).end();
    return;
  }
  const step = body.tools?.some((tool) => tool.function?.name === TOOL_NAME.noop) ? { text: "OK" } : nextStep(body);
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

export const modelPort = await new Promise((resolve) => model.listen(0, "127.0.0.1", () => resolve(model.address().port)));
