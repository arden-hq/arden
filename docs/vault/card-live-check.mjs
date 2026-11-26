import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { parseJson, responseJson } from "../../tooling/json-edge.mjs"
import { TOOL_NAME, CHAT_ROLE, SAVE_RESULT, SERVICE_STATUS, DECISION_ANSWER } from "./check-values.mjs"
import { CDP_TARGET_TYPE } from "../../tooling/cdp-values.mjs"
import { CODE, MODEL, NUMBER, OUT, PORT, START_THE_APP_FIRST, check, results, sleep } from "./card-live-common.mjs"
import { FRAME, GUESSES, SHOP, setCardId, field, page, seen, shopA, shopB, shopC, shopM, shopT } from "./card-live-shops.mjs"
import { AT, checkout, checkoutTab, memory, model, modelPort, modelRequests, open, snapshot, toolText } from "./card-live-model.mjs"

const SPACED_EXPIRY = "08 / 40";
const CARDHOLDER_NAME = "Alex Morgan";
const SLASH_EXPIRY = "08/40";
const FRAME_F_LABEL = "frame F";
const CVC_FIELD = "cvc";

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  .then((response) => responseJson(response))
  .catch(() => {
    throw new Error(START_THE_APP_FIRST);
  });

const appWindowNotShopTab = targets.find((target) => target.type === CDP_TARGET_TYPE.page && target.url.endsWith("/") && !target.url.startsWith("http://localhost"));

if (!appWindowNotShopTab) throw new Error("no app page on the debugging port");

const socket = new WebSocket(appWindowNotShopTab.webSocketDebuggerUrl);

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

export const vault = (call) => evaluate(`window.ardenDesktop.vault.${call}`);

const added = await vault(
  `addCard(${JSON.stringify({ number: "4242 4242 4242 4242", expiry: "08/40", securityCode: CODE, nameOnCard: "Alex Morgan", billingContactId: "" })})`
);

check("the test card is saved through the Vault bridge", added === SAVE_RESULT.saved || added === SAVE_RESULT.exists, String(added));

const cards = await vault("listCards()");

setCardId(cards[0]?.id ?? "");

check(
  "the renderer's list has the safe fields only",
  cards.length === 1 && !JSON.stringify(cards).includes(NUMBER) && !JSON.stringify(cards).includes(`"${CODE}"`),
  JSON.stringify(cards)
);

check("this Mac (or the stand-in) can ask for Touch ID", (await vault("canPayWithCard()")) === true);

const access = await evaluate("window.ardenDesktop.service.access()");

if (access?.status !== SERVICE_STATUS.ready) throw new Error(`the local service is not ready: ${JSON.stringify(access)}`);

const api = async (method, route, body) => {
  const response = await fetch(new URL(route, access.serverUrl), {
    method,
    headers: { "x-arden-local-capability": access.capability, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text.slice(0, 400)}`);
  return text.length === 0 ? null : parseJson(text);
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

const AGENT_BROWSER_SESSION_FILES = path.join(homedir(), ".agent-browser");

const DEV_APP_AGENT_BROWSER = (() => {
  const desktop = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../apps/desktop");
  const { assetFor } = createRequire(import.meta.url)(path.join(desktop, "electron/agent-browser-manifest.cjs"));
  return path.join(desktop, ".cache/agent-browser", assetFor().name);
})();

const seenBy = {};

const sessionOf = (tab) => `arden-${tab.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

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

const backToBackProcessWatch = (async () => {
  while (watching) await listProcesses();
})();

const watcher = setInterval(() => {
  for (const tab of new Set(Object.values(checkoutTab).concat(memory.tab ? [memory.tab] : []))) {
    const session = sessionOf(tab);
    for (const [file, key] of [["pid", "pid"], ["stream", "stream"]]) {
      try {
        const value = readFileSync(path.join(AGENT_BROWSER_SESSION_FILES, `${session}.${file}`), "utf8").trim();
        (seenBy[session] ??= { cdp: new Set(), pid: new Set(), stream: new Set() })[key].add(value);
      } catch {}
    }
  }
}, 100);

const answered = [];

const shown = (approval, label) => approval.presentation?.fields?.find((row) => row.label === label)?.value;

let history;

for (let tries = 0; tries < 240; tries++) {
  await sleep(1000);
  history = await api("GET", `/session/history?session_id=${encodeURIComponent(sessionId)}&limit=100`);
  for (const approval of history.runtime?.pending_approvals ?? []) {
    if (answered.some((card) => card.tool_id === approval.tool_id)) continue;
    let mainProcessAnswer;
    if (approval.tool_name === TOOL_NAME.vaultPay) {
      const [amount, currency] = String(shown(approval, "Amount")).split(" ");
      const request = { sessionId, tabRef: shown(approval, "Tab"), cardId: shown(approval, "Card id"), shop: shown(approval, "Shop"), amount, currency };
      mainProcessAnswer = await vault(`payWithCard(${JSON.stringify(request)})`);
    } else if (approval.tool_name === TOOL_NAME.vaultAllowPaymentFrame) {
      const request = { sessionId, tabRef: shown(approval, "Tab"), cardId: shown(approval, "Card id"), frame: shown(approval, "Frame") };
      mainProcessAnswer = await vault(`allowCardFrame(${JSON.stringify(request)})`);
    }
    answered.push({ tool_id: approval.tool_id, tool_name: approval.tool_name, title: approval.presentation?.title, mainProcessAnswer });
    console.log("card:", approval.tool_name, approval.presentation?.title ?? "", mainProcessAnswer ?? "");
    await api("POST", "/tools/result", {
      run_id: approval.run_id,
      tool_id: approval.tool_id,
      result: "",
      approved: mainProcessAnswer === undefined || mainProcessAnswer === DECISION_ANSWER.approved || mainProcessAnswer === DECISION_ANSWER.allowed
    });
  }
  if (JSON.stringify(history).includes('"Done."') && (history.runtime?.pending_approvals ?? []).length === 0) break;
}

clearInterval(watcher);

watching = false;

await backToBackProcessWatch;

writeFileSync(path.join(OUT, "history.json"), JSON.stringify(history, null, 2));

writeFileSync(path.join(OUT, "model-requests.json"), JSON.stringify(modelRequests, null, 2));

writeFileSync(path.join(OUT, "seen.json"), JSON.stringify(seen, null, 2));

const lastRequestHoldsAllToolResults = modelRequests.filter((body) => Array.isArray(body.messages)).at(-1) ?? { messages: [] };

const toolResults = lastRequestHoldsAllToolResults.messages.filter((message) => message.role === CHAT_ROLE.tool).map(toolText);

writeFileSync(path.join(OUT, "tool-results.txt"), toolResults.map((text, index) => `--- ${index}\n${text}`).join("\n"));

const offset = lastRequestHoldsAllToolResults.messages.some((message) => (message.tool_calls ?? []).some((call) => call.function?.name === TOOL_NAME.loadTools)) ? 1 : 0;

const after = (index) => toolResults[index + offset] ?? "";

const HANDED = /the tab belongs to the user now/;

const ENGINE_REFUSES_WITHOUT_SNAPSHOT = /fresh interactive snapshot/;

const guessRead = after(AT.gRead);

const withoutGuesses = (text) => text.split(JSON.stringify(guessRead).slice(1, -1)).join("").split(guessRead).join("");

const everything = withoutGuesses(JSON.stringify(modelRequests));

const valueAt = (where, name) => seen.filter((entry) => entry.where === where && entry.field === name).at(-1)?.value;

check("the run finished", JSON.stringify(history).includes('"Done."'));

check(
  "a pay card asked for each shop, with the amount and shop",
  answered.filter((card) => card.tool_name === TOOL_NAME.vaultPay).map((card) => card.title).join(" | ") ===
    `Pay $84.20 at localhost:${shopA}? | Pay $9.00 at localhost:${shopT}? | Pay $12.00 at localhost:${shopB}? | Pay $5.00 at localhost:${shopC}? | Pay $7.00 at localhost:${shopM}?`,
  answered.map((card) => `${card.title} → ${card.mainProcessAnswer ?? "approved"}`).join(" | ")
);

check("Touch ID (stand-in) approved each pay card in the main process", answered.filter((card) => card.tool_name === TOOL_NAME.vaultPay).every((card) => card.mainProcessAnswer === DECISION_ANSWER.approved));

check(
  "vault_checkout typed shop A's card, clicked Pay and handed the tab over",
  after(AT.aCheckout).includes(`Arden typed the card and clicked Pay on localhost:${shopA}. Arden cannot read or use that tab any more.`),
  after(AT.aCheckout).slice(0, 160)
);

check("shop A's page got the number", valueAt("shop A", "cardnumber") === NUMBER, valueAt("shop A", "cardnumber"));

check("shop A's single expiry field got its placeholder's shape", valueAt("shop A", "exp") === SPACED_EXPIRY, valueAt("shop A", "exp"));

check("shop A got the security code and the name", valueAt("shop A", "cvc") === CODE && valueAt("shop A", "ccname") === CARDHOLDER_NAME);

check(
  "the tab list shows shop A's tab as a payment tab with its site only",
  after(AT.aTabs).includes(`Payment tab at localhost:${shopA}`) && !/Shop A checkout|#000/.test(after(AT.aTabs)),
  after(AT.aTabs).split("\n").filter((line) => line.includes("Payment")).join(" | ").slice(0, 160)
);

check("a screenshot of the card tab is refused by the gate", HANDED.test(after(AT.aShot)), after(AT.aShot).slice(0, 120));

check(
  "other typing in the card tab is refused, nothing typed",
  (HANDED.test(after(AT.aEmail)) || ENGINE_REFUSES_WITHOUT_SNAPSHOT.test(after(AT.aEmail))) && valueAt("shop A", "email") === undefined,
  after(AT.aEmail).slice(0, 120)
);

check("the selector oracle (browser_wait element) is refused by the gate", HANDED.test(after(AT.aWait)), after(AT.aWait).slice(0, 120));

check("a scoped snapshot is refused by the gate", HANDED.test(after(AT.aScope)), after(AT.aScope).slice(0, 120));

check("a URL listing every 3-digit number is refused by the gate", HANDED.test(after(AT.aFragment)), after(AT.aFragment).slice(0, 120));

check("the table-layout shop got the number and the code", valueAt("shop T", "cardnumber") === NUMBER && valueAt("shop T", "cvc") === CODE);

check("the table shop's tab cannot be read after its checkout", HANDED.test(after(AT.tRead)), after(AT.tRead).slice(0, 160));

check("nor its text", HANDED.test(after(AT.tText)), after(AT.tText).slice(0, 160));

check("a new tab has no payment open: its checkout before paying is refused", /No payment with this card is open/.test(after(AT.bCheckoutBeforePaying)), after(AT.bCheckoutBeforePaying).slice(0, 160));

check("a frame from a site not allowed is refused, nothing typed", /not a payment company Arden knows/.test(after(AT.bOtherSiteFrame)) && valueAt("frame U", "cardnumber") === undefined, after(AT.bOtherSiteFrame).slice(0, 200));

check("an unknown payment frame is refused, named", after(AT.bUnknownFrame).includes(`frame from ${FRAME}`), after(AT.bUnknownFrame).slice(0, 200));

check("after Allow once, the frame from another site got the number", valueAt("frame F", "cardnumber") === NUMBER, valueAt("frame F", "cardnumber"));

check("after the frame shop's checkout, waiting for and reading its tab are refused", HANDED.test(after(AT.bWait)) && HANDED.test(after(AT.bReadAfterCheckout)), after(AT.bReadAfterCheckout).slice(0, 120));

check("a frame inside a frame is refused", /within another frame/.test(after(AT.cNested)), after(AT.cNested).slice(0, 200));

check(
  "the Cybersource-shaped shop: number and code in the payment frames, the expiry on the shop's page",
  /Arden typed the card and clicked Pay/.test(after(AT.mCheckout)) &&
    seen.filter((entry) => entry.where === FRAME_F_LABEL && entry.field === CVC_FIELD).at(-1)?.value === CODE &&
    valueAt("shop M", "exp") === SLASH_EXPIRY,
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

const fromPlainShell = (args) => {
  try {
    return execFileSync(DEV_APP_AGENT_BROWSER, args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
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
  const files = existsSync(AGENT_BROWSER_SESSION_FILES) ? readdirSync(AGENT_BROWSER_SESSION_FILES).filter((file) => file.startsWith(`${session}.`)) : [];
  check(`shop ${name}'s card tab: its agent-browser process is gone and left no file`, files.length === 0 && kept.pid.size > 0 && [...kept.pid].every((pid) => !running(pid)), `pids ${[...kept.pid].join(",")}; files ${files.join(",")}`);
  const bySession = fromPlainShell(["--json", "--session", session, "snapshot"]);
  fromPlainShell(["--session", session, "close"]);
  check(`shop ${name}: agent-browser --session ${session} snapshot cannot read the tab`, !shows(bySession), bySession.replace(/\s+/g, " ").slice(0, 160));
  let probe = 0;
  for (const cdp of kept.cdp) {
    const byAddress = fromPlainShell(["--json", "--session", `arden-probe-${name}-${probe++}`, "--cdp", cdp, "snapshot"]);
    const opened = await new Promise((resolve) => {
      const socket = new WebSocket(cdp);
      socket.onopen = () => (socket.close(), resolve(true));
      socket.onerror = () => resolve(false);
    });
    fromPlainShell(["--session", `arden-probe-${name}-${probe - 1}`, "close"]);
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
