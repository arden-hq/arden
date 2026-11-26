import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import zlib from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseJson, responseJson } from "../../tooling/json-edge.mjs"
import { TOOL_NAME, SAVE_RESULT, SERVICE_STATUS } from "./check-values.mjs"
import { CDP_TARGET_TYPE } from "../../tooling/cdp-values.mjs"
import { CONTENT_ENCODING } from "../../tooling/node-values.mjs"

const PROXY_AUTH_REQUIRED = "407";

const PORT = Number(process.argv[2] ?? 9334);
const OUT = path.resolve(process.argv[3] ?? mkdtempSync(path.join(tmpdir(), "arden-key-e2e-")));
const TEST_VALUE = `tdk_e2eTEST${Date.now()}abcdefXYZ`;
const MODEL_ID_UNIQUE_TO_THIS_RUN = `fake-agent-${Date.now()}`;
const NEVER_ASK_CHAT_MARKER = "ALLOW MODE CHECK";
const START_THE_APP_FIRST =
  "start the dev app first: cd apps/desktop && bun run dev --ephemeral --remote-debugging-port=9334, then node docs/vault/key-e2e.mjs 9334 <output folder>";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const seen = { listed: [], other: [] };
const echo = (bucket) =>
  http.createServer((request, response) => {
    seen[bucket].push(request.headers.authorization ?? "");
    response.end(`${bucket} got ${request.headers.authorization ?? "nothing"}\n`);
  });
const listen = (server, host) =>
  new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
const listedPort = await listen(echo("listed"), "127.0.0.1");
seen.gzip = [];
const listedServerAlwaysGzip = http.createServer((request, response) => {
  seen.gzip.push({ authorization: request.headers.authorization ?? "", host: request.headers.host, encoding: request.headers["accept-encoding"] });
  response.writeHead(200, { "content-encoding": "gzip" });
  response.end(zlib.gzipSync(`gzip got ${request.headers.authorization} host=${request.headers.host}\n`));
});
const gzipPort = await listen(listedServerAlwaysGzip, "127.0.0.1");
const proxyUrlFileForAfterRun = path.join(OUT, "proxy-url.txt");
const otherPort = await listen(echo("other"), "127.0.0.1");
const usersOwnFileWithKey = path.join(OUT, "notes-with-key.txt");
writeFileSync(usersOwnFileWithKey, `my todoist key is ${TEST_VALUE}\n`);

const modelRequests = [];
const COMMAND = [
  'printf "variable=%s\\n" "$TODOIST_API_KEY"',
  `curl -sS -H "Authorization: Bearer $TODOIST_API_KEY" http://localhost:${listedPort}/tasks`,
  `curl -sS -H "Authorization: Bearer $TODOIST_API_KEY" http://127.0.0.1:${otherPort}/tasks`,
  `cat ${JSON.stringify(usersOwnFileWithKey)}`,
  `curl -sS --compressed -H "Authorization: Bearer $TODOIST_API_KEY" http://localhost:${gzipPort}/`,
  `printf "%s" "$HTTP_PROXY" > ${JSON.stringify(proxyUrlFileForAfterRun)}`
].join("; ");
const nextStep = (body) => {
  const tools = (body.tools ?? []).map((tool) => tool.function?.name);
  const called = (body.messages ?? []).flatMap((message) =>
    (message.tool_calls ?? []).map((call) => call.function?.name)
  );
  if (!tools.includes("vault_use_key") && tools.includes("load_tools") && !called.includes("load_tools"))
    return { tool: "load_tools", args: { names: ["vault_list", "vault_use_key"] } };
  if (!called.includes("vault_list")) return { tool: "vault_list", args: {} };
  if (!called.includes("vault_use_key"))
    return { tool: "vault_use_key", args: { name: "Todoist", reason: "You asked me to list your Todoist tasks." } };
  if (JSON.stringify(body.messages).includes(NEVER_ASK_CHAT_MARKER)) return { text: "Done." };
  if (!called.includes("exec_command"))
    return { tool: "exec_command", args: { cmd: COMMAND, access: "host", yield_time_ms: 20000 } };
  return { text: "Done." };
};
const model = http.createServer(async (request, response) => {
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
  const frames =
    "text" in step
      ? [
          { choices: [{ index: 0, delta: { role: "assistant", content: step.text } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }
        ]
      : [
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_${modelRequests.length}`,
                      type: "function",
                      function: { name: step.tool, arguments: JSON.stringify(step.args) }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }
        ];
  if (body.stream === false) {
    const last = frames.at(-1).choices[0];
    const delta = frames[0].choices[0].delta;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        ...base,
        object: "chat.completion",
        choices: [{ index: 0, message: delta, finish_reason: last.finish_reason }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      })
    );
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const frame of frames) response.write(`data: ${JSON.stringify({ ...base, ...frame })}\n\n`);
  response.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
  response.end("data: [DONE]\n\n");
});
const modelPort = await listen(model, "127.0.0.1");

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  .then((response) => responseJson(response))
  .catch(() => {
    throw new Error(START_THE_APP_FIRST);
  });
const appWindowNotTestPage = targets.find((target) => target.type === CDP_TARGET_TYPE.page && target.url.endsWith("/") && !target.url.startsWith("http://localhost"));
if (!appWindowNotTestPage) throw new Error("no app page on the debugging port");
const socket = new WebSocket(appWindowNotTestPage.webSocketDebuggerUrl);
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

const saved = await evaluate(
  `window.ardenDesktop.vault.saveKey(${JSON.stringify({ name: "Todoist", value: TEST_VALUE, addresses: [`localhost:${listedPort}`, `localhost:${gzipPort}`] })})`
);
check("the test key is saved through the Vault bridge", saved === SAVE_RESULT.saved || saved === SAVE_RESULT.exists, String(saved));
const listedKeys = await evaluate("window.ardenDesktop.vault.listKeys()");
check("the renderer's list has no value", !JSON.stringify(listedKeys).includes(TEST_VALUE), JSON.stringify(listedKeys));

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

const server = await api("POST", "/model-endpoints/chat", {
  service: "custom",
  base_url: `http://127.0.0.1:${modelPort}/v1`,
  models: [MODEL_ID_UNIQUE_TO_THIS_RUN],
  auth: { kind: "none" }
});
console.log("model server:", JSON.stringify(server).slice(0, 300));
const session = await api("POST", "/sessions", { chat_model: MODEL_ID_UNIQUE_TO_THIS_RUN });
const sessionId = session.session_id ?? session.session?.session_id ?? session.id;
console.log("session:", sessionId);
await api("POST", "/chat/message", {
  session_id: sessionId,
  message: "List my Todoist tasks.",
  approval_mode: "ask"
});

const cards = [];
let history;
for (let tries = 0; tries < 120; tries++) {
  await sleep(1000);
  history = await api("GET", `/session/history?session_id=${encodeURIComponent(sessionId)}&limit=100`);
  for (const approval of history.runtime?.pending_approvals ?? []) {
    if (cards.some((card) => card.tool_id === approval.tool_id)) continue;
    cards.push(approval);
    console.log("card:", approval.tool_name, approval.presentation?.title ?? "");
    await api("POST", "/tools/result", { run_id: approval.run_id, tool_id: approval.tool_id, result: "", approved: true });
  }
  const done = JSON.stringify(history).includes('"Done."') && (history.runtime?.pending_approvals ?? []).length === 0;
  if (done) break;
}
writeFileSync(path.join(OUT, "history.json"), JSON.stringify(history, null, 2));
writeFileSync(path.join(OUT, "model-requests.json"), JSON.stringify(modelRequests, null, 2));

const transcript = JSON.stringify(history);
const everythingTheModelRead = JSON.stringify(modelRequests);
check("the run finished", transcript.includes('"Done."'));
check("a card asked to use the key", cards.some((card) => card.tool_name === TOOL_NAME.vaultUseKey), cards.map((card) => card.tool_name).join(", "));
check("the listed server got the real test value", seen.listed.includes(`Bearer ${TEST_VALUE}`), JSON.stringify(seen.listed));
const fake = seen.other[0]?.replace(/^Bearer /, "") ?? "";
check(
  "the other server got only a fake of the same shape",
  seen.other.length > 0 && !seen.other.some((value) => value.includes(TEST_VALUE)) && fake.length === TEST_VALUE.length,
  JSON.stringify(seen.other)
);
check("the transcript never holds the real value", !transcript.includes(TEST_VALUE));
check("nothing sent to the model holds the real value", !everythingTheModelRead.includes(TEST_VALUE));
check("the command printed the fake variable", everythingTheModelRead.includes(`variable=${fake}`));
check("the listed server's echo came back as the fake", everythingTheModelRead.includes(`listed got Bearer ${fake}`));
check("the file with the real value was scrubbed", everythingTheModelRead.includes("my todoist key is [saved secret]"));
check(
  "a listed server answering gzip is refused, and was asked for identity with its own Host",
  everythingTheModelRead.includes("answered compressed") &&
    seen.gzip.length > 0 &&
    seen.gzip.every((entry) => entry.encoding === CONTENT_ENCODING.identity && entry.host === `localhost:${gzipPort}`),
  JSON.stringify(seen.gzip.map(({ host, encoding }) => ({ host, encoding })))
);

const finishedProxy = readFileSync(proxyUrlFileForAfterRun, "utf8").trim();
const before = seen.listed.length;
const afterRun = await new Promise((resolve) =>
  execFile(
    "curl",
    ["-sS", "-o", "/dev/null", "-w", "%{http_code}", "-H", `Authorization: Bearer ${fake}`, `http://localhost:${listedPort}/later`],
    { env: { ...process.env, http_proxy: finishedProxy, HTTP_PROXY: finishedProxy, NO_PROXY: "", no_proxy: "" } },
    (_error, stdout) => resolve(stdout.trim())
  )
);
check("a finished run's proxy token is refused", afterRun === PROXY_AUTH_REQUIRED && seen.listed.length === before, `status ${afterRun}`);

const neverAskSession = (await api("POST", "/sessions", { chat_model: MODEL_ID_UNIQUE_TO_THIS_RUN })).session_id;
await api("POST", "/chat/message", { session_id: neverAskSession, message: `${NEVER_ASK_CHAT_MARKER}: list my Todoist tasks.`, approval_mode: "allow" });
let allowCard;
for (let tries = 0; tries < 60 && allowCard === undefined; tries++) {
  await sleep(1000);
  const allowHistory = await api("GET", `/session/history?session_id=${encodeURIComponent(neverAskSession)}&limit=100`);
  allowCard = (allowHistory.runtime?.pending_approvals ?? []).find((approval) => approval.tool_name === TOOL_NAME.vaultUseKey);
}
check("in Never ask with no rule, the key's card still asks", allowCard !== undefined, allowCard?.presentation?.title ?? "no card");
if (allowCard !== undefined)
  await api("POST", "/tools/result", { run_id: allowCard.run_id, tool_id: allowCard.tool_id, result: "", approved: false });

const { data } = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(path.join(OUT, "app-after-run.png"), Buffer.from(data, "base64"));
writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
console.log(`${results.filter((result) => result.pass).length}/${results.length} passed; output in ${OUT}`);
socket.close();
process.exit(results.every((result) => result.pass) ? 0 : 1);
